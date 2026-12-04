---
id: perm-pam
titre: "Qu'est-ce que PAM, et que se passe-t-il entre le mot de passe et le shell ?"
niveau: 3
tags: [pam, ssh, authentification, session]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu sais que l'authentification Linux n'est pas codée dans `sshd` ou
`sudo`, mais déléguée à une pile de modules configurable, et que tu en connais les quatre
groupes. Il attend que tu saches lire une ligne de `/etc/pam.d` et dire ce qu'elle change.
Penser que PAM ne sert qu'au mot de passe, et ignorer qu'il pose aussi les limites et la
session, est la réponse qui inquiète.

## Réponse en 30 secondes

PAM, Pluggable Authentication Modules, est une bibliothèque que les programmes qui donnent
un accès, comme `sshd`, `sudo`, `login` ou `su`, appellent au lieu de vérifier eux-mêmes.
Chaque service a son fichier dans `/etc/pam.d`, organisé en quatre groupes : `auth`
vérifie l'identité, `account` dit si le compte a le droit d'entrer maintenant, `password`
change le secret, `session` prépare et défait la session. Chaque ligne appelle un module,
comme `pam_unix` pour `/etc/shadow`, `pam_limits` pour les limites ou `pam_systemd` pour
enregistrer la session, avec une règle de contrôle : `required`, `requisite`, `sufficient`
ou `optional`. Debian factorise le tout dans les fichiers `common-*`.

## Comprendre

Dans la VM, le fichier du service `sudo` tient en quatre lignes utiles, et celui de
`common-auth`, inclus par la plupart des services, en trois.

```console
session    required   pam_limits.so
@include common-auth
@include common-account
@include common-session-noninteractive
auth	[success=1 default=ignore]	pam_unix.so nullok
auth	requisite			pam_deny.so
auth	required			pam_permit.so
```

La pile `auth` se lit de haut en bas. `pam_unix` compare le mot de passe à l'empreinte de
`/etc/shadow`. S'il réussit, la règle `success=1` saute une ligne, donc `pam_deny`, et
`pam_permit` termine en succès. S'il échoue, `default=ignore` passe à la ligne suivante,
`pam_deny`, qui échoue toujours, et `requisite` arrête la pile sur un refus. Cette forme à
sauts permet à Debian d'insérer d'autres méthodes, une clé matérielle ou un annuaire, avant
la ligne `pam_deny`, sans réécrire chaque service.

La pile `session` agit sur le processus lui-même. Pose une limite pour le compte
`lr04-carol` dans `/etc/security/limits.d`, puis relis la limite de descripteurs vue par un
shell lancé avec `sudo -u lr04-carol` : elle passe de 524288 à 512. Aucun programme n'a lu ce
fichier, sauf `pam_limits`, appelé par la ligne `session required pam_limits.so` du service
`sudo`, juste avant que sudo ne lance la commande.

```diagram
type: sequence
caption: Avec une clé ssh, la pile auth de PAM n'est pas appelée ; account et session le sont toujours, et ce sont elles qui posent limites et session.
actors: [client, sshd, libpam, shell]
steps:
  - client -> sshd: clé publique
  - note sshd: vérifie la clé lui-même
  - sshd -> libpam: account (pam_nologin, pam_unix)
  - libpam --> sshd: compte valide
  - sshd -> libpam: session (loginuid, systemd, limits)
  - note libpam: limites posées, session logind créée
  - sshd => shell: setuid, execve du shell
  - shell -> sshd: exit
  - sshd -> libpam: fermeture de session
```

L'ordre compte en dépannage. Avec une clé publique, `sshd` authentifie lui-même : la pile
`auth` n'est pas utilisée, mais `UsePAM yes` fait passer quand même chaque connexion par
`account` et `session`. Un compte expiré dans `/etc/shadow`, refusé par `pam_unix` au
groupe `account`, ou un fichier `/etc/nologin`, lu par `pam_nologin`, bloque donc aussi les
connexions par clé. Le journal de ssh montre la trace des deux étapes : la ligne `Accepted
publickey` de sshd, puis l'ouverture de session par `pam_unix(sshd:session)`. Ensuite
`pam_systemd` enregistre la session auprès de `systemd-logind`, ce qui crée le cgroup de la
session et la rend visible dans `loginctl`.

Le fichier `sshd` illustre aussi une règle de Debian : la pile `session` du service appelle
`pam_loginuid`, puis inclut `common-session`, où se trouvent `pam_umask`, `pam_unix` et
`pam_systemd`, et n'appelle `pam_limits` et `pam_env` qu'après. Pour comprendre ce que reçoit une session, on lit la pile du
service concerné en suivant les `@include`, pas un fichier isolé.

## Vérifie-le toi-même

Lis les piles du service `sudo` et de `common-auth`, sans les commentaires.

```bash
grep -vE '^\s*(#|$)' /etc/pam.d/sudo /etc/pam.d/common-auth
```

- `-vE` : `-v` inverse la sélection, donc garde les lignes qui ne correspondent pas ; `-E`
  active les expressions étendues.
- `'^\s*(#|$)'` : désigne les commentaires et les lignes vides.

```console
/etc/pam.d/sudo:session    required   pam_limits.so
/etc/pam.d/sudo:@include common-auth
/etc/pam.d/sudo:@include common-account
/etc/pam.d/sudo:@include common-session-noninteractive
/etc/pam.d/common-auth:auth	[success=1 default=ignore]	pam_unix.so nullok
/etc/pam.d/common-auth:auth	requisite			pam_deny.so
/etc/pam.d/common-auth:auth	required			pam_permit.so
```

Prédis la limite de descripteurs vue par `lr04-carol`, avant et après la règle.

```bash
sudo useradd -m -s /bin/bash lr04-carol
sudo -u lr04-carol bash -c 'ulimit -Hn'
echo 'lr04-carol hard nofile 512' | sudo tee /etc/security/limits.d/lr04.conf
sudo -u lr04-carol bash -c 'ulimit -Hn'
sudo rm -f /etc/security/limits.d/lr04.conf
```

- `useradd -m -s /bin/bash` : crée le compte, son répertoire personnel et son shell.
- `sudo -u lr04-carol` : lance la commande sous ce compte ; `bash -c` : exécute la chaîne donnée.
- `rm -f` : supprime la règle sans confirmation.
- `ulimit -Hn` : affiche la limite dure (`-H`) du nombre de descripteurs ouverts (`-n`).
- `hard nofile 512` : limite dure de 512 descripteurs pour ce compte, lue par `pam_limits`.

```console
524288
lr04-carol hard nofile 512
512
```

Lis enfin la trace d'une connexion ssh par clé, celle de l'outil `x.sh` du labo.

```bash
sudo journalctl -u ssh --since "-3min" --no-pager -o cat | tail -3
```

- `journalctl -u ssh` : les entrées de l'unité `ssh.service` ; `--since "-3min"` : des
  trois dernières minutes.
- `--no-pager` : sans pagineur ; `-o cat` : le message seul ; `tail -3` : les trois dernières lignes.

```console
pam_unix(sshd:session): session closed for user admin
Accepted publickey for admin from 192.0.2.1 port 39186 ssh2: ED25519 […]
pam_unix(sshd:session): session opened for user admin(uid=1000) by admin(uid=0)
```

L'adresse de l'hôte est remplacée par une adresse de documentation, et l'empreinte de la
clé est coupée. Supprime le compte avec `sudo userdel -r lr04-carol`.

## Idée reçue

« Avec des clés ssh, PAM n'intervient plus. » Seule la pile `auth` est court-circuitée.
`account` et `session` tournent à chaque connexion, et c'est là que se jouent l'expiration
du compte, `/etc/nologin`, les limites de ressources et l'enregistrement auprès de logind.
Retirer `UsePAM` pour « simplifier » supprime tout cela en silence.

## Relances probables

- **Où l'umask d'une session ssh est-elle posée ?** Par `pam_umask` dans `common-session` ;
  voir [[perm-umask]].
- **Pourquoi `sudo` ouvre-t-il une session PAM ?** Pour appliquer à la commande les limites
  et l'environnement de la cible, et journaliser l'ouverture ; voir [[perm-sudo]].
- **Que fait `requisite` de plus que `required` ?** `required` laisse la pile continuer et
  ne renvoie l'échec qu'à la fin ; `requisite` rend la main tout de suite, ce qui évite de
  demander un mot de passe sur un canal jugé dangereux.

## Sources

- #link https://man7.org/linux/man-pages/man8/pam.8.html#DESCRIPTION — pam(8) : bibliothèque appelée par les programmes qui donnent un accès, quatre groupes account, auth, password et session, fichiers de `/etc/pam.d`.
- #link https://man7.org/linux/man-pages/man5/pam.conf.5.html#DESCRIPTION — pam.conf(5) : syntaxe d'une ligne, règles `required`, `requisite`, `sufficient`, `optional` et forme `[valeur=action]` où un entier saute N modules.
- #link https://man7.org/linux/man-pages/man8/pam_unix.8.html#DESCRIPTION — pam_unix(8) : authentification et validité du compte à partir de `/etc/passwd` et `/etc/shadow`.
- #link https://man7.org/linux/man-pages/man8/pam_limits.8.html#DESCRIPTION — pam_limits(8) : limites de ressources posées dans la session, lues dans `limits.conf` et `limits.d`.
- #link https://man7.org/linux/man-pages/man8/pam_systemd.8.html#DESCRIPTION — pam_systemd(8) : enregistre la session auprès de systemd-logind et de la hiérarchie des cgroups.
- #link https://man7.org/linux/man-pages/man5/sshd_config.5.html#DESCRIPTION — sshd_config(5), `UsePAM` : traitement PAM des groupes account et session pour tous les types d'authentification.
