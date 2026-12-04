---
id: tls-a-quoi-sert
titre: "Qu'apporte TLS, et qu'est-ce qu'un certificat ?"
niveau: 1
tags: [tls, certificat, pki]
verifie: docs
---

## Ce que l'intervieweur cherche

Le jury veut entendre les trois garanties de TLS, et surtout comprendre que le chiffrement ne
sert à rien si le client ne vérifie pas à qui il parle. La réponse qui inquiète : « TLS
chiffre les données », sans un mot sur l'authentification ni sur ce que contient un
certificat.

## Réponse en 30 secondes

TLS, Transport Layer Security, crée un canal sûr au-dessus d'une connexion fiable comme TCP.
Il apporte trois garanties : la confidentialité, car seuls les deux bouts lisent les
données ; l'intégrité, car toute modification en route est détectée ; et l'authentification
du serveur, toujours, et du client en option. L'authentification repose sur un certificat :
un document qui lie une clé publique à un nom, comme `www.lab.test`, et qui est signé par
une autorité de certification. Le client fait confiance à quelques autorités racines
installées d'avance, vérifie la signature, la date et le nom, puis exige que le serveur
prouve qu'il détient la clé privée correspondante.

## Comprendre

Imagine que tu te connectes au Wi-Fi d'un hôtel et que quelqu'un, sur le même réseau, se
fait passer pour la passerelle. Il voit passer tous tes paquets et peut en modifier. Sans
TLS, il lit ton mot de passe et change la page reçue. Avec un chiffrement sans
authentification, il ouvre une session chiffrée avec toi, une autre avec le vrai serveur,
et relaie en lisant tout au milieu. Ce scénario, l'attaque de l'homme du milieu, explique
pourquoi l'authentification est la garantie qui compte le plus.

La RFC 9846, qui décrit TLS 1.3 depuis juillet 2026 en remplacement de la RFC 8446, énumère les
trois propriétés. L'authentification : le serveur est toujours authentifié, le client
facultativement. La confidentialité : après l'établissement, seuls les deux bouts voient les
données, mais leur longueur n'est pas cachée. L'intégrité : un attaquant ne peut pas
modifier les données sans que ce soit détecté. Ces propriétés doivent tenir face à un
attaquant qui contrôle entièrement le réseau.

```diagram
type: blocks
caption: L'autorité signe le certificat une fois, hors ligne ; à chaque connexion, le client vérifie cette signature avec la racine qu'il possède déjà, puis demande au serveur de prouver qu'il détient la clé privée.
nodes:
  - {id: ac, label: Autorité (AC), sub: "signe avec sa clé privée", at: [1, 1], style: store}
  - {id: cert, label: Certificat, sub: "nom, clé, dates, signature", at: [2, 1], style: accent}
  - {id: srv, label: Serveur, sub: "garde la clé privée", at: [3, 1]}
  - {id: magasin, label: Magasin de confiance, sub: "racines installées d'avance", at: [1, 2], style: store}
  - {id: cli, label: Client, sub: "curl, navigateur", at: [3, 2], style: ext}
edges:
  - ac -> cert: signe
  - srv -- cert
  - srv => cli: envoie
  - cli --> magasin: vérifie la signature
```

Un certificat X.509, le format décrit par la RFC 5280, contient principalement quatre
choses. Un sujet et des noms : le champ SAN, Subject Alternative Name, liste les noms DNS
ou adresses IP pour lesquels le certificat vaut. Une clé publique, dont seul le serveur
possède la moitié privée. Une période de validité, entre `notBefore` et `notAfter`. Enfin
l'émetteur et sa signature, qui prouvent qu'une autorité de certification, AC en
abrégé, a vérifié que le demandeur contrôle bien ces noms.

Le client vérifie alors une chaîne. Le certificat du serveur est signé par une AC
intermédiaire, elle-même signée par une AC racine. La racine est déjà dans le magasin de
confiance du client, par exemple le paquet `ca-certificates` d'une distribution Linux. Le
client remonte les signatures jusqu'à cette racine, contrôle les dates, puis compare le nom
qu'il a demandé avec la liste SAN.

Reste une étape, sans laquelle un certificat volé suffirait. Un certificat est public : le
serveur l'envoie à n'importe qui. Pendant la poignée de main, le serveur signe donc avec sa
clé privée un résumé de l'échange en cours, dans le message `CertificateVerify`. Le client
vérifie cette signature avec la clé publique du certificat, ce qui prouve qu'il parle au
détenteur de la clé et non à un copiste.

TLS est indépendant de l'application : HTTPS est simplement HTTP transporté dans TLS, sur
le port 443. Les protocoles comme SMTP, IMAP, PostgreSQL ou l'API de Kubernetes utilisent
le même mécanisme. Pour le voir message par message, suis [[tls-poignee-main-13]].

## Idée reçue

« Un cadenas dans le navigateur prouve que le site est honnête. » Le cadenas prouve que tu
parles au détenteur d'un certificat valide pour ce nom, et que personne ne lit l'échange.
Il ne dit rien des intentions du propriétaire : une autorité délivre un certificat à
quiconque prouve le contrôle d'un domaine, y compris au domaine d'un hameçonneur.

## Relances probables

- **Pourquoi ne pas tout chiffrer avec la clé publique du serveur ?** Le chiffrement
  asymétrique est lent. TLS l'utilise pour s'accorder sur un secret partagé et pour
  signer, puis chiffre les données avec un algorithme symétrique rapide comme AES-GCM.
- **D'où vient le magasin de confiance ?** Du système ou du logiciel : le paquet de la
  distribution, le magasin du navigateur, ou un fichier passé à l'outil, comme l'option
  `--cacert` de curl. La chaîne et ses erreurs sont détaillées dans
  [[tls-chaine-confiance]].
- **Le client peut-il aussi s'authentifier ?** Oui, avec son propre certificat : c'est le
  mTLS, voir [[tls-mtls]].

## Sources

- #link https://www.rfc-editor.org/rfc/rfc9846.html#section-1 — RFC 9846, TLS 1.3, section 1 « Introduction » : les trois propriétés, authentification du serveur toujours et du client en option, confidentialité qui ne cache pas la longueur, intégrité.
- #link https://www.rfc-editor.org/info/rfc8446 — Fiche de la RFC 8446 : « Obsoleted by RFC 9846 ».
- #link https://www.rfc-editor.org/rfc/rfc9846.html#section-4.5.2 — RFC 9846, section 4.5.2 « Certificate Verify » : le serveur signe le résumé de la poignée de main avec la clé privée du certificat.
- #link https://www.rfc-editor.org/rfc/rfc5280.html#section-4.1 — RFC 5280, section 4.1 « Basic Certificate Fields » : émetteur, validité, sujet, clé publique et signature d'un certificat X.509.
- #link https://www.rfc-editor.org/rfc/rfc5280.html#section-4.2.1.6 — RFC 5280, section 4.2.1.6 « Subject Alternative Name » : l'extension qui porte les noms DNS et adresses IP du certificat.
