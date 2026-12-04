---
id: tls-revocation
titre: "Révocation des certificats : CRL, OCSP, stapling, et pourquoi cela marche mal ?"
niveau: 4
tags: [tls, revocation, ocsp, crl]
verifie: docs
---

## Ce que l'intervieweur cherche

Le jury veut savoir si tu comprends le dilemme de fond : un client qui ne peut pas joindre
le service de révocation doit choisir entre bloquer et laisser passer. Il apprécie que tu
connaisses l'évolution récente, l'abandon d'OCSP par Let's Encrypt et la montée des
certificats courts. La réponse qui inquiète affirme qu'une clé compromise est réglée dès
qu'on a cliqué sur « révoquer ».

## Réponse en 30 secondes

Révoquer, c'est annoncer qu'un certificat encore dans sa période de validité ne doit plus
être accepté, par exemple après le vol de la clé. Deux mécanismes existent. La CRL,
Certificate Revocation List, est une liste signée des numéros de série révoqués, publiée par
l'AC. OCSP, Online Certificate Status Protocol, interroge l'AC sur un seul certificat. OCSP
révèle à l'AC les sites visités et ajoute une dépendance réseau ; le stapling y répond en
faisant joindre la réponse par le serveur dans la poignée de main. Let's Encrypt a arrêté ses
répondeurs OCSP en août 2025 et ne publie plus que des CRL. La parade de fond reste la durée
de vie courte.

## Comprendre

Prends l'incident type : la clé privée d'un serveur fuit dans un dépôt public, le lundi. Le
certificat expire dans 80 jours. Tu le remplaces et tu demandes sa révocation dans l'heure.
La vraie question est de savoir quels clients refuseront l'ancien certificat si un attaquant
le présente, et à partir de quand.

La CRL est la réponse historique, décrite par la RFC 5280. L'AC publie à une adresse,
indiquée dans le certificat, une liste signée des numéros de série révoqués, avec la date de
la prochaine mise à jour. Le client la télécharge et la garde en cache. Son défaut est sa
taille et son délai : une liste peut peser lourd, et un client qui l'a en cache ignore une
révocation jusqu'à la mise à jour suivante.

OCSP, décrit par la RFC 6960, demande au répondeur de l'AC le statut d'un seul certificat, et
reçoit une réponse signée : bon, révoqué ou inconnu. C'est plus léger, mais cela pose deux
problèmes. Le premier est la vie privée : l'AC apprend quel site chaque adresse IP visite, et
c'est la raison principale donnée par Let's Encrypt pour arrêter OCSP. Le second est la
disponibilité : si le répondeur ne répond pas, le client doit choisir. S'il refuse la
connexion, une panne de l'AC casse tous les sites qu'elle certifie. S'il l'accepte, un
attaquant qui bloque la requête OCSP neutralise la révocation. Ce dilemme, échec bloquant
contre échec permissif, explique pourquoi la vérification en ligne a toujours mal marché.

Le stapling, ou agrafage, retourne le problème. Le serveur interroge lui-même le répondeur à
intervalles réguliers et joint la réponse signée, datée et de courte validité, à sa poignée
de main. Le client n'a plus à contacter l'AC. En TLS 1.3, cette réponse voyage dans une
extension `status_request` attachée au certificat dans le message `Certificate`. L'extension
« Must-Staple », ajoutée au certificat, demandait au client de refuser une poignée de main
sans réponse agrafée ; Let's Encrypt l'a abandonnée avec OCSP.

Le calendrier de Let's Encrypt montre où va l'industrie. Les adresses OCSP ont disparu des
certificats le 7 mai 2025, et les répondeurs ont été éteints le 6 août 2025 ; la révocation
passe par des CRL, que l'organisme juge mieux prises en charge par les navigateurs et
préférables pour la vie privée. Ses certificats de six jours, disponibles pour tous depuis
janvier 2026, ne contiennent même aucune adresse de révocation : leur courte durée tient lieu
de révocation. C'est la tendance de fond, avec des durées par défaut qui descendent vers 45
jours, voir [[tls-expiration]].

## Idée reçue

« Un certificat révoqué est refusé partout dans la minute. » La révocation n'agit que chez
les clients qui la vérifient, au rythme de leur cache. Un outil en ligne de commande ne le
fait souvent que sur demande : curl attend une liste fournie par `--crlfile`, et `openssl
verify` ne consulte une CRL qu'avec l'option `-crl_check`. La protection
réelle après une fuite de clé vient de la date d'expiration, d'où l'intérêt des durées
courtes.

## Relances probables

- **Que fais-tu concrètement après une fuite de clé privée ?** Générer une nouvelle clé,
  obtenir et déployer un nouveau certificat, révoquer l'ancien auprès de l'AC, puis chercher
  comment la clé a fui. Changer de certificat sans changer de clé ne sert à rien.
- **Pourquoi le stapling protège-t-il la vie privée ?** Parce que c'est le serveur, et non
  chaque visiteur, qui interroge l'AC : l'AC ne voit plus qui visite le site.
- **Et pour une PKI interne, mTLS entre services ?** Les mêmes outils existent, mais la
  solution courante est des certificats de quelques heures ou jours renouvelés
  automatiquement, comme décrit dans [[tls-mtls]].

## Ce qui distingue une réponse senior

Un senior pose le dilemme échec bloquant contre échec permissif avant de parler de protocole,
parce que c'est lui qui explique trente ans de révocation peu fiable. Il sait que les CRL
reviennent au premier plan et que la durée de vie courte devient la vraie réponse. Il ajoute
qu'un plan de réponse à une fuite de clé se prépare d'avance : qui peut demander la
révocation, en combien de temps on redéploie, et quels clients internes vérifient vraiment
la révocation.

## Sources

- #link https://www.rfc-editor.org/rfc/rfc5280.html#section-5 — RFC 5280, section 5 « CRL and CRL Extensions Profile » : liste signée des certificats révoqués, avec la date de prochaine mise à jour.
- #link https://www.rfc-editor.org/rfc/rfc6960.html#section-2 — RFC 6960, OCSP, section 2 « Protocol Overview » : requête sur un certificat et réponse signée good, revoked ou unknown.
- #link https://www.rfc-editor.org/rfc/rfc6066.html#section-8 — RFC 6066, section 8 « Certificate Status Request » : l'extension status_request qui permet au serveur d'agrafer une réponse OCSP.
- #link https://www.rfc-editor.org/rfc/rfc9846.html#section-4.5.1.1 — RFC 9846, section 4.5.1.1 « OCSP Status and SCT Extensions » : en TLS 1.3, la réponse OCSP voyage dans une extension du certificat.
- #link https://letsencrypt.org/2024/12/05/ending-ocsp/ — Let's Encrypt, « Ending OCSP Support in 2025 » : URL OCSP retirées le 7 mai 2025, répondeurs éteints le 6 août 2025, raison de vie privée, fin de Must-Staple, CRL jugées mieux prises en charge.
- #link https://letsencrypt.org/2025/01/16/6-day-and-ip-certs/ — Let's Encrypt : les certificats de six jours ne contiennent ni URL OCSP ni URL de CRL.
- #link https://man7.org/linux/man-pages/man1/curl.1.html — Manuel de curl : `--crlfile` fournit une CRL au format PEM.
- #link https://docs.openssl.org/3.0/man1/openssl-verification-options/ — Options de vérification d'OpenSSL : `-crl_check` et `-crl_check_all` pour consulter les CRL.
