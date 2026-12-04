---
id: sec-images
titre: "Comment t'assures-tu que les images qui tournent sur ton cluster sont celles que tu as validées ?"
niveau: 3
tags: [image, digest, signature, admission]
verifie: cluster
---

## Ce que l'intervieweur cherche

Le jury veut savoir si ta sécurité s'arrête au manifeste ou si elle couvre ce que le
manifeste désigne. Il attend quatre idées distinctes : le contenu de l'image, son
identité exacte, son origine, et le contrôle à l'entrée du cluster. La réponse qui
l'inquiète est « on scanne les images dans la CI », sans rien qui relie l'image scannée
à celle qui tourne.

## Réponse en 30 secondes

Je réponds à quatre questions. Que contient l'image : une base minimale, un utilisateur
non root, et un scan de vulnérabilités à la construction puis régulièrement, parce que
des failles sont publiées après le build. Est-ce bien celle que j'ai testée : je la
désigne par son digest, l'empreinte de son contenu, et non par un tag que n'importe qui
peut déplacer dans le registre. Qui l'a construite : la CI la signe, par exemple avec
Cosign, et la signature est liée au digest. Enfin le cluster le vérifie-t-il : une
règle d'admission refuse les images hors de mes registres ou sans digest, et un
contrôleur comme Kyverno ou le policy-controller de Sigstore vérifie la signature avant
d'admettre le Pod.

## Comprendre

Sur le laboratoire, lance un Pod avec l'image `agnhost:2.53`, désignée par son tag. Le
manifeste dit `agnhost:2.53`, mais le champ `status` du Pod indique ce qui tourne
réellement : `agnhost@sha256:99c6b4bb…`, une empreinte de 64 caractères hexadécimaux. Le
tag est ce que tu as demandé, le digest est ce que tu as obtenu. Rien ne garantit que
ces deux-là désigneront la même image demain.

Un tag est une étiquette que le registre associe à une image, et que quiconque a le
droit de pousser peut réassocier à une autre. Un digest est le hachage du contenu de
l'image : il est calculé, pas attribué, donc deux images différentes ne peuvent pas le
partager. Écrire `image@sha256:…` dans un manifeste fige ce qui sera exécuté. C'est le
point d'ancrage de tout le reste, parce qu'un scan ou une signature portent sur un
contenu précis, donc sur un digest.

```diagram
type: blocks
caption: Le digest relie les étapes. La CI scanne et signe un digest, le manifeste demande ce digest, l'admission vérifie, le nœud tire exactement ce contenu.
nodes:
  - {id: ci, label: CI, sub: "construit, scanne, signe", at: [1, 1], style: ext}
  - {id: reg, label: registre, sub: "image et signature", at: [2, 1], style: store}
  - {id: node, label: nœud, sub: "tire image@sha256:…", at: [3, 1]}
  - {id: man, label: manifeste, sub: "image@sha256:…", at: [1, 2], style: ext}
  - {id: adm, label: admission, sub: "registre, digest, signature", at: [3, 2], style: accent}
edges:
  - ci -> reg: pousse
  - reg -> node: contenu
  - man -> adm: Pod
  - adm --> reg: lit la signature
  - adm -> node: Pod admis
```

Le contenu se traite avant le cluster. La liste de contrôle de la documentation demande
des images réduites au programme et à ses dépendances, sans shell ni outil de débogage,
construites pour un utilisateur non privilégié. Elle demande aussi un scan à la
construction et en cours de déploiement. Un scan compare les paquets de l'image à une
base de vulnérabilités connues : une image saine le jour du build peut donc devenir
vulnérable sans avoir changé, et seul un scan répété le révèle.

L'origine se prouve par une signature. Avec Sigstore, l'outil Cosign signe l'image et
range par défaut la signature dans le registre, à côté d'elle. Le mode recommandé
n'utilise pas de clé à long terme. La CI présente son identité OIDC, une autorité nommée
Fulcio lui délivre un certificat de courte durée, et la signature est inscrite avec le
digest dans un journal public, Rekor. Vérifier revient alors à poser une question précise : cette image
a-t-elle été signée par telle identité, délivrée par tel émetteur ? Les images du projet
Kubernetes sont signées ainsi.

Reste à faire appliquer ces exigences. Une signature que personne ne vérifie ne protège
rien, et un développeur pressé écrira toujours un tag. Le contrôle se place à
l'admission, en deux étages. Les règles qui ne lisent que le manifeste, registre autorisé
et présence d'un digest, tiennent dans une ValidatingAdmissionPolicy, sans composant
supplémentaire : c'est l'expérience ci-dessous. La vérification d'une signature exige
d'interroger le registre, donc un webhook. Le policy-controller de Sigstore le fait pour
les namespaces qui portent un label d'activation. Kyverno le fait avec sa politique
ImageValidatingPolicy, dont l'option `mutateDigest` remplace en plus le tag par le digest.

## Vérifie-le toi-même

La partie sur les scans et les signatures s'appuie sur la documentation. Le digest et la
règle d'admission se vérifient sur le laboratoire. Lance un Pod par son tag, puis
compare ce que tu as demandé à ce qui tourne.

```bash
kubectl create namespace demo-sec-img
kubectl -n demo-sec-img run par-tag --image=registry.k8s.io/e2e-test-images/agnhost:2.53 -- pause
kubectl -n demo-sec-img wait --for=condition=Ready pod/par-tag --timeout=90s
kubectl -n demo-sec-img get pod par-tag -o jsonpath='{.spec.containers[0].image}{"\n"}{.status.containerStatuses[0].imageID}{"\n"}'
```

- `-n demo-sec-img` : le namespace de travail.
- `--image=...` : l'image, ici désignée par un tag ; `--` introduit la commande du conteneur.
- `--for=condition=Ready` : attend que le Pod soit prêt ; `--timeout=90s` abandonne
  après une minute et demie.
- `-o jsonpath='...'` : affiche l'image demandée, puis l'identifiant de l'image qui tourne.

```console
registry.k8s.io/e2e-test-images/agnhost:2.53
registry.k8s.io/e2e-test-images/agnhost@sha256:99c6b4bb4a1e1df3f0b3752168c89358794d02258ebebc26bf21c29399011a85
```

Pose maintenant une politique qui exige, pour les Pods de ce namespace, des images du
registre `registry.k8s.io` désignées par leur digest.

```bash
kubectl apply -f - <<'EOF'
apiVersion: admissionregistration.k8s.io/v1
kind: ValidatingAdmissionPolicy
metadata:
  name: sec-images-epinglees
spec:
  failurePolicy: Fail
  matchConstraints:
    resourceRules:
    - apiGroups: [""]
      apiVersions: ["v1"]
      operations: ["CREATE", "UPDATE"]
      resources: ["pods"]
  variables:
  - name: conteneurs
    expression: "object.spec.containers + (has(object.spec.initContainers) ? object.spec.initContainers : [])"
  validations:
  - expression: "variables.conteneurs.all(c, c.image.startsWith('registry.k8s.io/'))"
    message: "les images doivent venir de registry.k8s.io"
  - expression: "variables.conteneurs.all(c, c.image.contains('@sha256:'))"
    message: "les images doivent etre designees par leur digest"
---
apiVersion: admissionregistration.k8s.io/v1
kind: ValidatingAdmissionPolicyBinding
metadata:
  name: sec-images-epinglees-demo
spec:
  policyName: sec-images-epinglees
  validationActions: ["Deny"]
  matchResources:
    namespaceSelector:
      matchLabels:
        kubernetes.io/metadata.name: demo-sec-img
EOF
```

- `-f -` : lit les manifestes sur l'entrée standard, ici le texte placé entre les deux `EOF`.

Attends une quinzaine de secondes, puis prédis le sort de trois Pods : une image d'un
autre registre, la même image qu'avant par son tag, puis par son digest.

```bash
kubectl -n demo-sec-img run autre-registre --image=docker.io/library/busybox:1.36 -- sleep 3600
kubectl -n demo-sec-img run encore-tag --image=registry.k8s.io/e2e-test-images/agnhost:2.53 -- pause
kubectl -n demo-sec-img run epingle --image=registry.k8s.io/e2e-test-images/agnhost@sha256:99c6b4bb4a1e1df3f0b3752168c89358794d02258ebebc26bf21c29399011a85 -- pause
```

```console
The pods "autre-registre" is invalid: : ValidatingAdmissionPolicy 'sec-images-epinglees' with binding 'sec-images-epinglees-demo' denied request: les images doivent venir de registry.k8s.io
The pods "encore-tag" is invalid: : ValidatingAdmissionPolicy 'sec-images-epinglees' with binding 'sec-images-epinglees-demo' denied request: les images doivent etre designees par leur digest
pod/epingle created
```

Les deux premiers sont refusés avec ton message, le troisième passe. Le Pod `par-tag`,
créé avant la politique, tourne toujours : l'admission ne juge que les nouvelles
écritures. Supprime les objets.

```bash
kubectl delete validatingadmissionpolicybinding sec-images-epinglees-demo
kubectl delete validatingadmissionpolicy sec-images-epinglees
kubectl delete namespace demo-sec-img
```

## Idée reçue

« Un tag de version précis, comme `v1.4.2`, suffit : ce n'est pas `latest`. » Un tag de
version est une convention, pas une garantie. Le registre accepte qu'on le réassocie à
une autre image, par erreur ou par malveillance, et tes nœuds tireront la nouvelle sans
que le manifeste ait changé d'un caractère. Seul le digest est lié au contenu. La bonne
pratique garde le tag pour l'humain et ajoute le digest pour la machine :
`image:v1.4.2@sha256:…`, forme dans laquelle Kubernetes n'utilise que le digest.

## Relances probables

- **La politique ci-dessus est-elle complète ?** Non. Elle ne lit pas les conteneurs
  éphémères, ajoutés par une sous-ressource du Pod, et elle refuse le Pod seulement,
  donc un Deployment fautif est accepté puis reste sans Pod. Le même piège est décrit
  dans [[sec-validating-admission-policy]].
- **Pourquoi ne pas vérifier la signature dans une ValidatingAdmissionPolicy ?** Parce
  qu'une expression CEL (Common Expression Language, le langage de ces politiques) ne
  fait aucun appel réseau, et que la signature est rangée dans
  le registre. Il faut un webhook, avec la dépendance que cela ajoute sur le chemin des
  écritures.
- **Le scan en CI suffit-il ?** Non, puisqu'une faille peut être publiée après le build.
  Il faut aussi scanner régulièrement ce qui est déployé, et pouvoir reconstruire
  l'image sur une base corrigée.
- **Comment prouver ce que la CI a réellement fait pour produire l'image ?** Par une
  attestation de provenance, signée comme l'image, ce que développe
  [[sec-supply-chain]].

## Sources

- #link https://kubernetes.io/docs/concepts/containers/images/#image-names — Images, section « Image names » : un tag peut être déplacé vers une autre image, un digest est le hachage du contenu et ne change pas ; avec un tag et un digest, seul le digest sert au téléchargement.
- #link https://kubernetes.io/docs/concepts/security/security-checklist/#images — Security Checklist, section « Images » : images minimales, utilisateur non privilégié, références par digest ou signature vérifiée à l'admission, scan à la construction et en déploiement.
- #link https://kubernetes.io/docs/tasks/administer-cluster/verify-signed-artifacts/ — Verify Signed Kubernetes Artifacts : les images du projet sont signées avec Cosign sans clé à long terme, et se vérifient par identité et émetteur ; à l'admission, la page renvoie au policy-controller de Sigstore.
- #link https://docs.sigstore.dev/about/overview/ — Sigstore, Overview : Cosign signe, Fulcio délivre un certificat de courte durée lié à une identité OIDC, Rekor journalise la signature.
- #link https://docs.sigstore.dev/cosign/signing/signing_with_containers/ — Sigstore, Signing Containers : `cosign sign` signe une image et dépose par défaut la signature dans le registre de conteneurs.
- #link https://docs.sigstore.dev/policy-controller/overview/ — Sigstore, Kubernetes Policy Controller : un contrôleur d'admission qui valide signatures et attestations, activé par namespace avec le label `policy.sigstore.dev/include`.
- #link https://kyverno.io/docs/policy-types/image-validating-policy/#validationconfigurations — Kyverno v1.20, ImageValidatingPolicy : le type de politique stable qui vérifie signatures et attestations des images ; l'option `mutateDigest` de `validationConfigurations` remplace le tag par le digest.
- #link https://kubernetes.io/docs/concepts/workloads/pods/ephemeral-containers/ — Ephemeral Containers : un conteneur éphémère s'ajoute par un point d'accès dédié de l'API, pas par une modification directe de `pod.spec`.
- #link https://kubernetes.io/docs/reference/access-authn-authz/validating-admission-policy/#variable-composition — Validating Admission Policy, section « Variable composition » : le champ `variables` nomme une sous-expression réutilisée par les validations.
