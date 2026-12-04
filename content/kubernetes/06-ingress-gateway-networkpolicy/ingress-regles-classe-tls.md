---
id: net-ingress-regles
titre: "Dans un Ingress, à quoi servent ingressClassName, host, path, pathType et la section tls ?"
niveau: 2
tags: [ingress, ingressclass, pathtype, tls]
verifie: cluster
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu sais lire et écrire un Ingress sans tâtonner, et que tu connais les
endroits où il surprend : un Ingress sans classe que personne ne sert, un préfixe qui
attrape plus que prévu, un certificat qui n'est pas le bon. La réponse qui l'inquiète
récite les champs sans savoir ce que fait le contrôleur quand la requête ne correspond à
rien.

## Réponse en 30 secondes

`ingressClassName` désigne un objet IngressClass, qui nomme le contrôleur chargé de cet
Ingress : c'est ce qui permet à plusieurs contrôleurs de cohabiter. Chaque règle porte un
`host`, comparé à l'en-tête `Host` de la requête, et une liste de chemins. Chaque chemin a
un `pathType` obligatoire : `Exact` pour une égalité stricte, `Prefix` pour un préfixe
comparé segment par segment, `ImplementationSpecific` quand on s'en remet au contrôleur.
Si plusieurs chemins correspondent, le plus long gagne. La section `tls` associe des noms
d'hôte à un Secret de type `kubernetes.io/tls` : le contrôleur termine le TLS sur le
port 443 et parle en clair aux Pods. Tout ce qui dépasse ce socle dépend du contrôleur.

## Comprendre

Dans le laboratoire, l'Ingress `boutique` répond pour l'hôte `boutique.demo.test` et
répartit trois chemins entre deux Services : `/` en `Prefix` vers `site`, `/api` en
`Prefix` vers `api`, et `/inventaire` en `Exact` vers `api`. Chaque Service renvoie le nom
de son Pod, ce qui permet de voir quelle règle a gagné.

Le premier champ lu est **`ingressClassName`**. Il contient le nom d'un objet IngressClass,
de portée cluster, dont le champ `spec.controller` identifie un contrôleur : ici
`traefik.io/ingress-controller`. Chaque contrôleur ne sert que les Ingress dont la classe
le désigne. Un Ingress sans classe reçoit la classe par défaut du cluster, s'il en existe
une, marquée par l'annotation `ingressclass.kubernetes.io/is-default-class`. Le laboratoire
n'en a pas : dans l'expérience, un Ingress sans classe et un Ingress de classe `nginx`
reçoivent tous les deux un 404. Ce point dépend du contrôleur. La documentation de Traefik
indique que, sans son option `ingressClass`, il sert aussi les Ingress sans classe. C'est
pour cette raison que l'installation du chapitre fixe cette option.

Le champ `host` est comparé à l'en-tête `Host`. Un nom précis exige l'égalité. Un nom à
joker comme `*.demo.test` couvre exactement un niveau de sous-domaine. Une règle sans
`host` s'applique à toutes les requêtes qui arrivent sur le point d'entrée.

Les chemins se lisent avec leur `pathType`. Voici ce que dit la spécification pour les
chemins de l'expérience, et ce que le cluster a répondu.

| Chemin demandé | Règle retenue selon la spécification | Pourquoi |
|---|---|---|
| `/produits` | `/` Prefix, vers `site` | seul `/` correspond |
| `/api`, `/api/`, `/api/v1` | `/api` Prefix, vers `api` | le chemin correspondant le plus long gagne |
| `/inventaire` | `/inventaire` Exact, vers `api` | égalité stricte |
| `/inventaire/`, `/inventaire/x` | `/` Prefix, vers `site` | `Exact` n'accepte ni barre finale ni suite |
| `/apixyz` | `/` Prefix, vers `site` | `/api` et `/apixyz` n'ont pas le même premier élément |

Le dernier cas est le piège. La spécification dit que `Prefix` compare le chemin élément
par élément, les éléments étant séparés par `/`. Le préfixe `/api` ne correspond donc pas
à `/apixyz`. Le cluster a suivi le tableau sur toutes les lignes sauf celle-là : Traefik
v3.8, par défaut, compare des caractères, et `/apixyz` part vers `api`. Il faut activer son
option `strictPrefixMatching` pour obtenir le comportement de la spécification. C'est un
écart de ce contrôleur dans cette version, pas une règle de Kubernetes.

Traefik s'écarte aussi sur le départage. La spécification donne la priorité au chemin le
plus long, puis au type `Exact`. Traefik traduit chaque chemin en une expression et classe
les expressions par longueur. Le chemin `/inventaire` de l'expérience est assez long pour
gagner, mais un chemin `Exact` de moins de sept caractères, comme `/ab`, perd contre le
préfixe `/` : la requête part vers `site`. La documentation de Kubernetes prévient que les
contrôleurs diffèrent légèrement entre eux : un Ingress ne se déplace pas d'un contrôleur
à l'autre sans rejouer ses cas limites.

La section `tls` liste des noms d'hôte et le Secret qui contient le certificat et la
clé, sous les noms `tls.crt` et `tls.key`. Le contrôleur présente ce certificat aux clients
qui annoncent cet hôte dans l'extension SNI de TLS, le Server Name Indication, déchiffre,
puis relaie la requête en clair vers les Pods. L'API ne prévoit que le port 443. Les hôtes
de la section `tls` doivent être ceux des règles. Dans l'expérience, l'Ingress `web`, qui
n'a pas de section `tls`, répond quand même en HTTPS, avec un certificat autosigné généré
par Traefik : un client qui vérifie les certificats le refuse. Et le HTTP en clair continue
de répondre à côté du HTTPS, parce que la redirection ne fait pas partie de l'API Ingress.

## Vérifie-le toi-même

L'expérience réutilise le contrôleur et le namespace `demo-net` de
[[net-ingress-controleur]]. Crée deux applications qui répondent chacune par le nom de leur
Pod, quel que soit le chemin.

```bash
for app in site api; do
  kubectl -n demo-net create deployment $app \
    --image=registry.k8s.io/e2e-test-images/agnhost:2.53 -- /agnhost serve-hostname --port=8080
  kubectl -n demo-net expose deployment $app --port=80 --target-port=8080
done
kubectl -n demo-net rollout status deployment/site
kubectl -n demo-net rollout status deployment/api
```

- `-n demo-net` : le namespace des applications.
- `--image=...` : agnhost est l'image de test du projet Kubernetes ; `serve-hostname`
  répond à toute requête HTTP par le nom du Pod.
- `--` : ce qui suit est la commande du conteneur, et non plus une option de `kubectl`.
- `--port=8080` (de `serve-hostname`) : le port d'écoute dans le conteneur.
- `--port=80` (de `expose`) : le port du Service ; `--target-port=8080` : le port du Pod.

Crée l'Ingress, puis une fonction `route` qui demande une série de chemins. Prédis la
réponse à `/apixyz` et à `/inventaire/`.

```bash
kubectl apply -n demo-net -f - <<'EOF'
apiVersion: networking.k8s.io/v1
kind: Ingress
metadata:
  name: boutique
spec:
  ingressClassName: net-traefik
  rules:
    - host: boutique.demo.test
      http:
        paths:
          - path: /
            pathType: Prefix
            backend:
              service:
                name: site
                port:
                  number: 80
          - path: /api
            pathType: Prefix
            backend:
              service:
                name: api
                port:
                  number: 80
          - path: /inventaire
            pathType: Exact
            backend:
              service:
                name: api
                port:
                  number: 80
EOF
route() {
  for chemin in "$@"; do
    printf '%-14s ' "$chemin"
    curl -s -m 5 -H 'Host: boutique.demo.test' "http://127.0.0.1:18080$chemin"; echo
  done
}
sleep 3
route / /produits /api /api/ /api/v1 /apixyz /inventaire /inventaire/ /inventaire/x
```

- `-f -` : lit le manifeste sur l'entrée standard, ici le texte placé entre les deux `EOF`.
- `printf '%-14s '` : affiche le chemin demandé, complété à quatorze caractères.
- `sleep 3` : attend trois secondes, le temps que Traefik charge la nouvelle règle. Sans
  cette attente, la première requête peut recevoir un 404.
- `-s` : curl n'affiche pas sa barre de progression ; `-m 5` : il abandonne après cinq
  secondes.
- `-H 'Host: boutique.demo.test'` : envoie cet en-tête `Host`.

```console
ingress.networking.k8s.io/boutique created
/              site-6f7d6976c5-t6gbp
/produits      site-6f7d6976c5-t6gbp
/api           api-54848cf7d-wkb8l
/api/          api-54848cf7d-wkb8l
/api/v1        api-54848cf7d-wkb8l
/apixyz        api-54848cf7d-wkb8l
/inventaire    api-54848cf7d-wkb8l
/inventaire/   site-6f7d6976c5-t6gbp
/inventaire/x  site-6f7d6976c5-t6gbp
```

`/apixyz` est servi par `api`, contrairement à ce que dit la spécification. Active la
comparaison stricte dans Traefik et rejoue les deux chemins voisins.

```bash
helm upgrade net-traefik traefik --repo https://traefik.github.io/charts --version 43.0.0 \
  --namespace net-system --reuse-values --skip-crds \
  --set providers.kubernetesIngress.strictPrefixMatching=true
kubectl -n net-system rollout status deployment/net-traefik --timeout=180s
sleep 5
route /api/v1 /apixyz
```

- `--repo` : l'adresse du dépôt de charts ; `--version 43.0.0` : la version du chart.
- `--namespace net-system` : le namespace du contrôleur.
- `--reuse-values` : garde les réglages de l'installation et n'y ajoute que ce qui suit.
- `--skip-crds` : n'installe pas les types d'objets propres à Traefik.
- `--set providers.kubernetesIngress.strictPrefixMatching=true` : demande la comparaison
  par segments.
- `--timeout=180s` : laisse trois minutes au remplacement du Pod.
- `sleep 5` : attend cinq secondes. L'ancien Pod du proxy répond encore un instant après
  la fin du rollout, avec l'ancienne configuration.

```console
deployment "net-traefik" successfully rolled out
/api/v1        api-54848cf7d-wkb8l
/apixyz        site-6f7d6976c5-t6gbp
```

Passe à la classe. Affiche le contrôleur que nomme la classe `net-traefik`, puis crée un
Ingress sans classe et un Ingress d'une classe que personne ne sert.

```bash
kubectl get ingressclass net-traefik -o jsonpath='{.spec.controller}{"\n"}'
kubectl -n demo-net create ingress sans-classe --rule='sans-classe.demo.test/*=site:80'
kubectl -n demo-net create ingress autre-classe --class=nginx --rule='autre-classe.demo.test/*=site:80'
kubectl -n demo-net get ingress
for h in boutique sans-classe autre-classe; do
  curl -s -m 5 -o /dev/null -w "$h : %{http_code}\n" -H "Host: $h.demo.test" http://127.0.0.1:18080/
done
```

- `-o jsonpath='{.spec.controller}{"\n"}'` : n'affiche que le champ `spec.controller`.
- `--rule='hôte/*=site:80'` : une règle pour cet hôte, tous chemins, vers le port 80 du
  Service `site`.
- `--class=nginx` : remplit `ingressClassName` avec `nginx`.
- `-o /dev/null` : jette le corps de la réponse ; `-w "... %{http_code}\n"` : affiche le
  nom testé et le code HTTP.

```console
traefik.io/ingress-controller
ingress.networking.k8s.io/sans-classe created
ingress.networking.k8s.io/autre-classe created
NAME           CLASS         HOSTS                    ADDRESS   PORTS   AGE
autre-classe   nginx         autre-classe.demo.test             80      3s
boutique       net-traefik   boutique.demo.test                 80      32s
sans-classe    <none>        sans-classe.demo.test              80      3s
web            net-traefik   web.demo.test                      80      103s
boutique : 200
sans-classe : 404
autre-classe : 404
```

Les deux Ingress existent dans l'API et aucun contrôleur ne les sert. Termine par le TLS :
fabrique un certificat autosigné pour `boutique.demo.test`, range-le dans un Secret et
déclare-le dans l'Ingress.

```bash
openssl req -x509 -newkey rsa:2048 -nodes -days 30 \
  -keyout boutique.key -out boutique.crt \
  -subj '/CN=boutique.demo.test' -addext 'subjectAltName=DNS:boutique.demo.test'
kubectl -n demo-net create secret tls boutique-tls --cert=boutique.crt --key=boutique.key
kubectl -n demo-net patch ingress boutique --type=merge \
  -p '{"spec":{"tls":[{"hosts":["boutique.demo.test"],"secretName":"boutique-tls"}]}}'
kubectl -n demo-net get ingress boutique
```

- `req -x509` : produit directement un certificat autosigné.
- `-newkey rsa:2048` : crée une clé RSA de 2048 bits ; `-nodes` : ne la chiffre pas.
- `-days 30` : le certificat vaut trente jours.
- `-keyout`, `-out` : les fichiers de la clé et du certificat.
- `-subj '/CN=...'` : le nom du sujet ; `-addext 'subjectAltName=DNS:...'` : le nom d'hôte
  que les clients vérifient.
- `--cert`, `--key` : les fichiers placés dans le Secret sous `tls.crt` et `tls.key`.
- `--type=merge` : fusionne le JSON donné par `-p` dans l'objet, ici pour ajouter `spec.tls`.

```console
secret/boutique-tls created
ingress.networking.k8s.io/boutique patched
NAME       CLASS         HOSTS                ADDRESS   PORTS     AGE
boutique   net-traefik   boutique.demo.test             80, 443   42s
```

Appelle maintenant `boutique` en HTTPS en vérifiant le certificat, puis `web`, dont
l'Ingress n'a pas de section `tls`.

```bash
curl -sv -m 5 --cacert boutique.crt --resolve boutique.demo.test:18443:127.0.0.1 \
  https://boutique.demo.test:18443/api 2>&1 | grep -E 'subject:|issuer:|SSL certificate|^api'
curl -sv -m 5 -k --resolve web.demo.test:18443:127.0.0.1 \
  https://web.demo.test:18443/hostname 2>&1 | grep -E 'subject:|issuer:|SSL certificate|^web'
```

- `-sv` : silencieux pour la progression, bavard sur l'échange TLS.
- `--cacert boutique.crt` : seule autorité acceptée pour vérifier le serveur.
- `--resolve nom:18443:127.0.0.1` : fait pointer ce nom vers le laboratoire sans toucher au
  DNS, pour que curl envoie le bon nom dans le SNI.
- `-k` : ne vérifie pas le certificat du serveur.
- `grep -E '...'` : ne garde que le sujet, l'émetteur, le verdict et la réponse.

```console
*  subject: CN=boutique.demo.test
*  issuer: CN=boutique.demo.test
*  SSL certificate verify ok.
api-54848cf7d-wkb8l
*  subject: CN=TRAEFIK DEFAULT CERT
*  issuer: CN=TRAEFIK DEFAULT CERT
*  SSL certificate verify result: self-signed certificate (18), continuing anyway.
web-65fdcb68bd-s4hq6
```

Supprime les deux Ingress d'essai et les deux fichiers du certificat, qui sont maintenant
dans le Secret. Garde `boutique`, `site` et `api` pour la suite.

```bash
kubectl -n demo-net delete ingress sans-classe autre-classe
rm boutique.key boutique.crt
```

## Idée reçue

« Sans section `tls`, l'Ingress ne répond qu'en HTTP. » Cela dépend du contrôleur, et
l'expérience montre le contraire avec Traefik : le port HTTPS du proxy est ouvert pour
tous les Ingress, et il présente un certificat par défaut quand aucun Secret ne correspond
à l'hôte. Le risque est de croire un service protégé parce que `https://` répond, alors que
le certificat présenté n'est pas le sien. La bonne vérification regarde le sujet et
l'émetteur du certificat, pas seulement le code HTTP.

## Relances probables

- **Comment réécrire le chemin, par exemple retirer `/api` avant d'appeler le Service ?**
  L'API Ingress n'a pas de champ pour cela. Chaque contrôleur le propose à sa façon, le
  plus souvent par des annotations, ce qui lie le manifeste à ce contrôleur. Gateway API
  le prévoit dans la spécification avec des filtres, voir [[net-gateway-api]].
- **Que se passe-t-il si deux IngressClass sont marquées par défaut ?** L'admission refuse
  alors la création de tout Ingress qui ne nomme pas sa classe. Il faut garder au plus une
  classe par défaut dans le cluster.
- **Où le TLS s'arrête-t-il, et peut-on chiffrer jusqu'au Pod ?** Avec un Ingress, le TLS
  se termine au contrôleur et le trafic vers les Pods est en clair. Les autres modes,
  passthrough et re-chiffrement, sont comparés dans [[net-tls-terminaison]].

## Sources

- #link https://kubernetes.io/docs/concepts/services-networking/ingress/#path-types — Ingress, section « Path types » : les trois valeurs de `pathType`, la comparaison par segments de `Prefix`, le tableau d'exemples et la règle du chemin le plus long.
- #link https://kubernetes.io/docs/concepts/services-networking/ingress/#hostname-wildcards — Ingress, section « Hostname wildcards » : un joker ne couvre qu'un seul niveau de nom DNS.
- #link https://kubernetes.io/docs/concepts/services-networking/ingress/#ingress-class — Ingress, section « Ingress class » : l'IngressClass nomme le contrôleur qui met en œuvre la classe.
- #link https://kubernetes.io/docs/concepts/services-networking/ingress/#default-ingress-class — Ingress, section « Default IngressClass » : l'annotation de classe par défaut, et le refus d'admission quand plusieurs classes la portent.
- #link https://kubernetes.io/docs/concepts/services-networking/ingress/#tls — Ingress, section « TLS » : un seul port TLS, le 443, terminaison au point d'entrée, Secret avec `tls.crt` et `tls.key`, hôtes de `tls` identiques à ceux des règles.
- #link https://kubernetes.io/docs/concepts/services-networking/ingress/#prerequisites — Ingress, section « Prerequisites » : les contrôleurs fonctionnent de façon légèrement différente les uns des autres.
- #link https://doc.traefik.io/traefik/v3.8/reference/install-configuration/providers/kubernetes/kubernetes-ingress/#opt-providers-kubernetesIngress-strictPrefixMatching — Documentation de Traefik v3.8, option `strictPrefixMatching` : par défaut le préfixe est comparé caractère par caractère, l'option rétablit la comparaison par segments de la spécification.
- #link https://doc.traefik.io/traefik/v3.8/reference/routing-configuration/http/routing/rules-and-priority/#priority-calculation — Documentation de Traefik v3.8, « Rules & Priority », section « Priority Calculation » : par défaut, la priorité d'une règle est égale à la longueur de son expression, et la plus longue l'emporte.
- #link https://doc.traefik.io/traefik/v3.8/reference/install-configuration/providers/kubernetes/kubernetes-ingress/#opt-providers-kubernetesIngress-ingressClass — Documentation de Traefik v3.8, option `ingressClass` : laissée vide, Traefik traite aussi les Ingress sans classe.
