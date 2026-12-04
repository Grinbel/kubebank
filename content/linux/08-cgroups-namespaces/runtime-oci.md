---
id: iso-runtime-oci
titre: "Que fait un runtime OCI comme runc, et qui l'appelle ?"
niveau: 3
tags: [oci, runc, containerd, runtime]
verifie: docs
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu sais situer chaque étage entre `kubectl` et le processus du
conteneur, et ce que chacun fait réellement. Il attend le bundle OCI, les opérations
`create` et `start`, le shim de containerd et le rôle exact de runc. Croire que containerd
ou le kubelet créent eux-mêmes les namespaces, ou que runc reste en mémoire pendant toute
la vie du conteneur, est la réponse qui inquiète.

## Réponse en 30 secondes

runc est un runtime de bas niveau qui implémente la spécification OCI. Il reçoit un bundle,
c'est-à-dire un répertoire qui contient `config.json` et la racine du conteneur, et
applique ce que dit la configuration : namespaces, cgroup et limites, montages,
`pivot_root`, capabilities, filtre seccomp. L'opération `create` prépare tout sans lancer
le programme ; `start` le lance. Personne n'appelle runc à la main en production : le
kubelet parle à containerd par la CRI, containerd prépare l'image et le bundle, puis lance
un shim, `containerd-shim-runc-v2`, qui invoque runc et reste le parent du conteneur pour
récolter son code de sortie et garder ses flux d'entrée-sortie.

## Comprendre

Prends le démarrage d'un conteneur dans un Pod. Le kubelet ne crée aucun namespace : il
envoie une requête gRPC au runtime de conteneurs par la CRI, Container Runtime Interface,
l'interface stable par laquelle Kubernetes délègue l'exécution. containerd reçoit la
requête, prépare le système de fichiers du conteneur à partir des couches de l'image, par
un snapshotter, écrit la configuration, puis délègue l'exécution à un shim.

```diagram
type: sequence
caption: Le kubelet et containerd ne touchent jamais au noyau pour isoler ; c'est runc, appelé par le shim, qui pose namespaces, cgroup et racine.
actors: [kubelet, containerd, shim, runc, noyau]
steps:
  - kubelet -> containerd: CRI, créer le conteneur
  - note containerd: couches de l'image, bundle
  - containerd -> shim: containerd-shim-runc-v2 start
  - containerd -> shim: CreateTaskRequest
  - shim -> runc: create, avec le bundle
  - runc => noyau: namespaces, cgroup, pivot_root
  - containerd -> shim: StartRequest
  - shim -> runc: start
  - note shim: parent du conteneur
  - shim --> containerd: code de sortie
```

Le bundle est le contrat entre les étages. La spécification OCI le définit comme un
répertoire qui contient un fichier `config.json` obligatoire et la racine du conteneur,
désignée par `root.path`. `config.json` décrit tout : le programme à lancer, son
utilisateur, ses variables, les montages, les namespaces à créer ou à rejoindre, les
limites du cgroup, les capabilities, le profil seccomp, les chemins de `/proc` à masquer ou
à rendre en lecture seule. Le runtime n'a rien à deviner. Le shim monte la racine fournie
par le snapshotter dans le répertoire `rootfs/` du bundle et la démonte à la suppression.

La spécification découpe le cycle de vie en étapes. `create` doit fabriquer tout
l'environnement décrit par `config.json` sans exécuter le programme ; c'est le moment où
runc crée les namespaces, écrit le cgroup et monte la racine. Viennent ensuite les hooks
`prestart`, `createRuntime` et `createContainer`, puis `start` exécute le programme. Cette
séparation sert précisément les orchestrateurs : la documentation de runc rappelle que la
pile réseau du conteneur est souvent configurée entre `create` et `start`.

Le shim existe pour découpler. Il est lancé par containerd, écoute sur une socket ttRPC et
appelle runc par `fork` et `exec` pour chaque opération. Il reste le parent des processus
du conteneur, attend leur fin et renvoie le code de sortie à containerd. Un seul shim peut
gérer plusieurs conteneurs : avec Kubernetes, les conteneurs d'un même Pod partagent le
leur, regroupés par l'étiquette `io.kubernetes.cri.sandbox-id`. runc, lui, n'est qu'un
outil en ligne de commande appelé à chaque opération ; il n'a aucun démon.

## Idée reçue

« Docker, containerd et runc font la même chose. » Ce sont des étages différents.
containerd gère les images, les snapshots et le cycle de vie, et expose la CRI au kubelet.
runc applique un `config.json` au noyau. Le shim relie les deux et tient le conteneur. Un
autre runtime OCI, ou une sandbox à noyau propre, peut remplacer runc sans que containerd
change, puisque le shim reçoit le binaire du runtime en option.

## Relances probables

- **Où runc trouve-t-il les limites mémoire et CPU ?** Dans la section `linux.resources`
  de `config.json`, qu'il écrit dans les fichiers du cgroup ; voir [[iso-cpu-max]].
- **Comment runc construit-il la racine ?** Par un namespace mount et `pivot_root` sur le
  rootfs du bundle ; voir [[iso-rootfs]].
- **Que voit-on d'un conteneur lancé par containerd sur le nœud ?** Un processus ordinaire,
  enfant du shim, dans ses namespaces et son cgroup ; voir [[iso-conteneur-quoi]].
- **Comment Kubernetes décrit-il ces réglages dans un Pod ?** Par la spec du Pod, que le
  kubelet traduit pour le runtime ; voir [[pod-podspec-linux]].

## Sources

- #link https://github.com/opencontainers/runtime-spec/blob/main/bundle.md — spécification OCI, « Filesystem Bundle » : `config.json` obligatoire à la racine du bundle et racine du conteneur désignée par `root.path`.
- #link https://github.com/opencontainers/runtime-spec/blob/main/runtime.md — spécification OCI, « Runtime and Lifecycle » : `create` construit l'environnement sans lancer le programme, hooks `prestart`, `createRuntime`, `createContainer`, puis `start`.
- #link https://github.com/opencontainers/runtime-spec/blob/main/config-linux.md — spécification OCI, configuration Linux : namespaces, ressources du cgroup, seccomp, chemins masqués et en lecture seule.
- #link https://github.com/opencontainers/runc/blob/main/README.md — runc, README : `runc spec`, `runc create`, `runc start`, et la pile réseau configurée souvent entre `create` et `start`.
- #link https://github.com/containerd/containerd/blob/main/docs/runtime-v2.md — containerd, « Runtime v2 » : le shim invoqué par containerd, l'appel de runc par fork et exec, le montage du rootfs dans le bundle, un shim par Pod regroupé par `io.kubernetes.cri.sandbox-id`, et le code de sortie renvoyé à containerd.
- #link https://kubernetes.io/docs/concepts/containers/cri/#api — Kubernetes, « Container Runtime Interface » : protocole gRPC principal entre le kubelet et le runtime de conteneurs.
