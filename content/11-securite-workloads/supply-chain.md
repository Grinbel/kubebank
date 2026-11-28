---
id: sec-supply-chain
titre: "Comment sécurises-tu la chaîne d'approvisionnement logicielle jusqu'à l'admission dans le cluster ?"
niveau: 5
tags: [supply-chain, slsa, provenance, signature]
verifie: cluster
---

## Ce que l'intervieweur cherche

Le jury veut voir si tu sais relier le code source au conteneur qui tourne par une
chaîne de preuves vérifiables, et non par la confiance accordée à la CI. Il attend la
notion de provenance, les niveaux SLSA, la différence entre signer une image et attester
de sa fabrication, et l'endroit où la vérification se fait. La réponse qui l'inquiète
est « on signe nos images avec Cosign », sans dire qui vérifie quoi.

## Réponse en 30 secondes

Une signature dit qui a publié une image, pas comment elle a été fabriquée. J'ajoute
donc une attestation de provenance : un document signé par la plateforme de build, qui
nomme le dépôt source, la définition du build et le digest produit. SLSA gradue la
confiance qu'on peut lui accorder : au niveau 2, la provenance est signée par une
plateforme hébergée, au niveau 3 cette plateforme isole les builds et cache la clé de
signature aux étapes du build. À l'admission, un contrôleur comme le policy-controller
de Sigstore ou Kyverno vérifie, pour chaque digest, la signature et la provenance
attendues : bonne identité de build, bon dépôt. Une image sans ces preuves n'entre pas.

## Comprendre

Regarde les images du control plane du laboratoire. Le manifeste de l'API server demande
`registry.k8s.io/kube-apiserver:v1.37.0`, une image que le projet Kubernetes signe avec
Cosign. Pourtant l'identifiant de ce qui tourne n'est pas un digest de
`registry.k8s.io` : c'est `docker.io/library/import-2026-08-26@sha256:eff360f8…`, le nom
d'une image importée localement dans le nœud. C'est une particularité de ce laboratoire :
l'image de nœud de kind contient déjà les images du control plane, qui n'ont donc pas été
tirées du registre. Un contrôleur qui chercherait la signature du projet sous ce digest
ne la trouverait pas. La question n'est donc pas seulement « cette image est-elle
signée ? », mais « ce que j'exécute est-il relié, preuve par preuve, à ce
qui a été signé ? ».

Cette suite de preuves s'appelle la chaîne d'approvisionnement : le code source, le build,
le registre, puis le nœud. Chaque maillon est un point d'attaque. Un attaquant peut
pousser du code non relu, lancer un build depuis une copie modifiée du dépôt, altérer
l'image après le build, ou remplacer l'image dans le registre. Une signature ordinaire ne
couvre que la fin de la chaîne, parce qu'elle prouve qui détenait la clé ou l'identité au
moment de signer, rien de plus.

```diagram
type: blocks
caption: La provenance relie le source au digest, la signature relie le digest à son émetteur, et l'admission vérifie les deux avant de laisser le nœud tirer l'image.
nodes:
  - {id: src, label: dépôt source, sub: "commit relu", at: [1, 1], style: ext}
  - {id: build, label: plateforme de build, sub: "SLSA Build L3", at: [2, 1]}
  - {id: reg, label: registre, sub: "image, signature, provenance", at: [3, 1], style: store}
  - {id: adm, label: admission, sub: "identité, dépôt, digest", at: [3, 2], style: accent}
  - {id: node, label: nœud, sub: "tire image@sha256:…", at: [2, 2]}
edges:
  - src -> build: commit
  - build -> reg: image et provenance signée
  - adm --> reg: lit les preuves
  - adm -> node: Pod admis
  - reg -> node: image tirée par digest
```

La provenance comble ce vide. SLSA, pour Supply-chain Levels for Software Artifacts, en
fixe le format recommandé : une attestation in-toto qui nomme la plateforme de build par
son `builder.id`, le modèle de build par son `buildType`, les paramètres externes comme
le dépôt et la référence, et le digest de chaque artefact produit. Comme elle désigne le
digest, elle ne vaut que pour ce contenu précis.

SLSA gradue la confiance en niveaux de la piste Build. Au niveau 1, la provenance existe
mais peut être incomplète et non signée : elle évite des erreurs, pas des attaques. Au
niveau 2, une plateforme hébergée génère et signe elle-même la provenance, donc une
modification après le build se détecte. Au niveau 3, la plateforme empêche les builds de
s'influencer et rend la clé de signature inaccessible aux étapes définies par
l'utilisateur, donc un script de build compromis ne peut pas forger sa propre provenance.

Vérifier, selon la spécification, se fait en deux temps. D'abord on contrôle la
signature avec une racine de confiance, la liste des plateformes de build reconnues et du
niveau qu'on accorde à chacune, et on vérifie que le sujet de l'attestation est bien le
digest de l'image. Ensuite on compare la provenance à ce qu'on attend pour ce logiciel :
la bonne plateforme, le dépôt canonique et pas une copie, des paramètres connus. Dans
Kubernetes, ce contrôle se place à l'admission. Il exige de lire le registre, donc un
webhook comme le policy-controller de Sigstore ou Kyverno, et une image désignée par son
digest.

## Vérifie-le toi-même

Le format de la provenance et les niveaux SLSA s'appuient sur la spécification. Sur le
laboratoire, tu peux constater l'écart entre le nom demandé et l'identité de ce qui
tourne. Prédis d'abord : les quatre composants du control plane ont-ils un identifiant
venu de `registry.k8s.io` ?

```bash
kubectl -n kube-system get pods -l tier=control-plane -o custom-columns='POD:.metadata.name,IMAGE:.spec.containers[0].image,IMAGEID:.status.containerStatuses[0].imageID'
```

- `-n kube-system` : le namespace des composants système, lu sans rien modifier.
- `-l tier=control-plane` : ne garde que les Pods qui portent ce label, ceux du control
  plane.
- `-o custom-columns='...'` : affiche trois colonnes, le nom du Pod, l'image demandée et
  l'identifiant de l'image qui tourne.

```console
POD                                              IMAGE                                             IMAGEID
etcd-kubebank-control-plane                      registry.k8s.io/etcd:3.7.0-0                      sha256:270fbeb69717150d82de2f31e6d6a93a6a60f8843d63df68cebe33c4b59c5f78
kube-apiserver-kubebank-control-plane            registry.k8s.io/kube-apiserver:v1.37.0            docker.io/library/import-2026-08-26@sha256:eff360f86083f21c9ceaa64cbaa2e4d439d9e7e1d6834c21d25daac35e58015b
kube-controller-manager-kubebank-control-plane   registry.k8s.io/kube-controller-manager:v1.37.0   docker.io/library/import-2026-08-26@sha256:79bd77de40aa3294690796f94cdc8a08c4cf6a51a6a3500425c56c9e13622cc7
kube-scheduler-kubebank-control-plane            registry.k8s.io/kube-scheduler:v1.37.0            docker.io/library/import-2026-08-26@sha256:213e68034d4be2f89076d1d446501434d1bfdff862916392708f095f5fecb6e1
```

Aucun ne l'a. Trois portent le nom d'une image importée, et etcd n'a qu'un identifiant
local sans registre. Les images étaient préchargées dans le nœud kind, et rien ne dit
qu'elles sont celles que le projet a signées. Un contrôle d'admission fondé sur les signatures du
registre ne pourrait rien conclure pour ces Pods : les preuves portent sur un digest, et
ce digest n'est pas celui-là.

## Idée reçue

« Une image signée par notre CI est une image de confiance. » La signature prouve que
quelqu'un disposant de l'identité de la CI a signé ce digest. Si le build a été lancé
depuis une branche non relue, ou si un script du build a été modifié, la CI signe
fidèlement un contenu malveillant. C'est pourquoi SLSA vérifie aussi la provenance
contre des attentes, dépôt canonique et paramètres connus, et exige au niveau 3 que les
étapes du build ne puissent pas toucher à la clé de signature.

## Relances probables

- **SLSA garantit-il que le code est sûr ?** Non. La spécification exclut la qualité du
  code, la confiance dans le producteur lui-même et les dépendances, dont le niveau est
  indépendant de celui de l'artefact. Elle prouve que l'artefact vient du bon source par
  le bon build.
- **Comment vérifies-tu une provenance à la main ?** Avec `cosign verify-attestation`,
  qui contrôle la signature de l'attestation attachée à l'image, puis tu lis son contenu.
  Pour une signature sans clé, tu fixes l'identité attendue et son émetteur OIDC.
- **Pourquoi la ValidatingAdmissionPolicy ne suffit-elle pas ?** Parce qu'une
  expression CEL ne lit que l'objet soumis, sans appel réseau. Elle peut exiger un
  digest et un registre, comme dans [[sec-images]], mais la vérification des preuves
  demande un webhook. Les deux mécanismes sont comparés dans
  [[sec-validating-admission-policy]].
- **Et si le webhook de vérification tombe ?** Avec `failurePolicy: Fail`, plus aucun
  Pod concerné ne se crée. Cette panne et ses parades sont décrites dans
  [[ext-webhooks]].

## Ce qui distingue une réponse senior

Une réponse senior traite la vérification comme un système en production. Elle configure
explicitement les racines de confiance, quelles identités de build sont acceptées et à
quel niveau, parce qu'une plateforme qui se dit niveau 3 n'est crue que si tu le décides.
Elle avance par étapes : politique en mode avertissement, mesure des images qui
échoueraient, correction des chaînes de build, puis refus. Elle prévoit les exemptions
nécessaires, comme les images préchargées dans les nœuds, qui ne passent pas par le
registre. Elle garde un chemin d'urgence documenté si le contrôleur tombe, et surveille sa latence,
puisqu'il est sur le chemin de chaque création de Pod. Elle rappelle enfin la limite de
SLSA niveau 3 : la plateforme de build elle-même, et ses administrateurs, restent dans
la base de confiance.

## Sources

- #link https://slsa.dev/spec/v1.2/about#what-slsa-doesnt-cover — SLSA v1.2, About SLSA, section « What SLSA doesn't cover » : ni la qualité du code, ni la confiance dans le producteur, ni le niveau des dépendances.
- #link https://slsa.dev/spec/v1.2/build-track-basics#build-l2-hosted-build-platform — SLSA v1.2, Build Track Basics : au niveau 1 la provenance existe mais peut être incomplète et non signée ; au niveau 2 une plateforme hébergée génère et signe la provenance, ce qui détecte une altération après le build.
- #link https://slsa.dev/spec/v1.2/build-track-basics#build-l3-hardened-builds — même page, niveau 3 : builds isolés les uns des autres, clé de signature de la provenance inaccessible aux étapes définies par l'utilisateur.
- #link https://slsa.dev/spec/v1.2/build-provenance#model — SLSA v1.2, Build Provenance, section « Model » : `builder.id`, `buildType`, paramètres externes à vérifier, dépendances résolues et `subject` qui désigne les artefacts produits.
- #link https://slsa.dev/spec/v1.2/verifying-artifacts#step-1-check-slsa-build-level — SLSA v1.2, Verifying artifacts : racines de confiance associant identité de build et niveau, contrôle de la signature et du digest du sujet ; le niveau 3 ne couvre pas la compromission de la plateforme elle-même.
- #link https://slsa.dev/spec/v1.2/verifying-artifacts#step-2-check-expectations — même page : comparer l'identité de build, le dépôt canonique, `buildType` et les paramètres externes aux valeurs attendues.
- #link https://docs.sigstore.dev/cosign/verifying/verify/#verify-attestation — Sigstore, Verifying Signatures : `cosign verify` avec identité et émetteur OIDC attendus, et `cosign verify-attestation` pour les attestations.
- #link https://docs.sigstore.dev/policy-controller/overview/ — Sigstore, Kubernetes Policy Controller : validation des signatures et attestations à l'admission par des ClusterImagePolicy, activée par namespace, avec un comportement réglable pour les images sans politique.
- #link https://kubernetes.io/docs/tasks/administer-cluster/verify-signed-artifacts/ — Verify Signed Kubernetes Artifacts : les images du projet sont signées sans clé avec Cosign, se vérifient par identité et émetteur, puis se désignent par digest ; le policy-controller est cité pour l'admission.
- #link https://kubernetes.io/docs/concepts/security/security-checklist/#images — Security Checklist, section « Images » : références par digest, ou signature vérifiée à l'admission.
