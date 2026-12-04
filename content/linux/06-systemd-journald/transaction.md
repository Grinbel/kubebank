---
id: sysd-transaction
titre: "Que se passe-t-il quand tu tapes systemctl start ?"
niveau: 3
tags: [systemd, job, transaction, dependances]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury veut savoir si tu as un modèle de ce que fait systemd entre ta commande et le
processus lancé. Il attend les mots job et transaction, l'expansion des dépendances, le
calcul de l'ordre, et la façon dont l'échec d'une dépendance remonte. Décrire `start`
comme « systemd exécute la ligne `ExecStart=` » est trop court pour ce niveau.

## Réponse en 30 secondes

`systemctl` envoie la demande au PID 1 par D-Bus. systemd crée un job, une action en
attente sur une unité, ici `start`. Il construit autour une transaction : il ajoute un
job pour chaque `Wants=` et `Requires=`, récursivement, puis utilise les `After=` et
`Before=` pour ordonner ces jobs, vérifie qu'il n'y a ni cycle ni conflit, et les met en
file. Les jobs sans relation d'ordre partent en parallèle, les autres attendent. Si un
job requis échoue et que l'unité est ordonnée après lui, le job de l'unité échoue avec le
résultat `dependency`, et `systemctl` affiche « A dependency job failed ». Un job
seulement voulu par `Wants=` peut échouer sans rien emporter. `systemctl list-jobs`
montre la file en direct.

## Comprendre

Sur la VM de labo, `lr06-web` déclare `Requires=` et `After=` vers `lr06-c`, une
migration qui échoue au bout de trois secondes, et `Wants=` et `After=` vers `lr06-b`,
une préparation qui réussit en trois secondes. Une demi-seconde après un
`systemctl start --no-block lr06-web`, la file des jobs contient ceci.

```console
$ systemctl list-jobs --no-pager
JOB  UNIT             TYPE  STATE
3265 lr06-web.service start waiting
3364 lr06-b.service   start running
3363 lr06-c.service   start running

3 jobs listed.
```

Une seule commande a créé trois jobs. Ceux de `lr06-b` et `lr06-c` tournent en parallèle,
parce que rien ne les ordonne entre eux. Celui de `lr06-web` attend, parce que ses
`After=` le placent derrière les deux autres.

```diagram
type: sequence
caption: systemctl crée un job ; la transaction ajoute les dépendances, les ordonne, et l'échec du job requis fait échouer celui de lr06-web.
actors: [systemctl, systemd PID 1, lr06-c, lr06-b, lr06-web]
steps:
  - systemctl -> systemd PID 1: StartUnit lr06-web (D-Bus)
  - note systemd PID 1: transaction, 3 jobs ordonnés
  - systemd PID 1 -> lr06-c: job start (Requires=)
  - systemd PID 1 -> lr06-b: job start (Wants=)
  - lr06-b --> systemd PID 1: Finished, succès
  - lr06-c --> systemd PID 1: exit 1, Failed
  - systemd PID 1 => lr06-web: job annulé, result dependency
  - systemd PID 1 --> systemctl: A dependency job failed
```

Trois secondes plus tard, le journal raconte la fin.

```console
Dec 04 08:41:27.996745 labo systemd[1]: Finished lr06-b.service - lr06-b : prepare la base (3 s).
Dec 04 08:41:27.999601 labo systemd[1]: lr06-c.service: Main process exited, code=exited, status=1/FAILURE
Dec 04 08:41:27.999794 labo systemd[1]: lr06-c.service: Failed with result 'exit-code'.
Dec 04 08:41:28.000090 labo systemd[1]: Failed to start lr06-c.service - lr06-c : migration qui echoue.
Dec 04 08:41:28.000267 labo systemd[1]: Dependency failed for lr06-web.service - lr06-web : a besoin de c, aimerait b.
Dec 04 08:41:28.000288 labo systemd[1]: lr06-web.service: Job lr06-web.service/start failed with result 'dependency'.
```

Le processus de `lr06-web` n'a jamais été lancé. `lr06-b`, lui, reste actif : il a réussi,
et l'échec ne se propage pas en arrière vers une unité qui n'a rien demandé.

Le mot transaction a un sens précis. Avant de mettre quoi que ce soit en file, systemd
vérifie que l'ensemble est cohérent : pas de cycle d'ordre, pas d'unité à la fois
démarrée et arrêtée par un `Conflicts=`. S'il trouve un cycle, il tente de le casser en
retirant un job non essentiel, ce qu'il signale dans le journal, et refuse la
transaction s'il n'y arrive pas. C'est pourquoi une erreur de dépendance apparaît au
moment du `start`, et non au milieu du démarrage des unités.

L'échec ne remonte qu'avec un ordre. La règle de la documentation est la suivante : si
une unité requise échoue et que l'unité qui la requiert est ordonnée `After=` elle, cette
dernière n'est pas démarrée. Sans `After=`, les deux jobs partent ensemble, et l'unité
dépendante démarre même si sa dépendance échoue.

Le démarrage de la machine suit exactement le même chemin. Au boot, systemd lance un job
`start` sur `default.target`, en général `graphical.target` ou `multi-user.target`, et la
transaction tire, par les liens `.wants/`, tout ce qui a été activé. Une cible n'est
qu'une unité sans processus qui sert de point de rendez-vous.

## Vérifie-le toi-même

Crée les trois unités, `lr06-b` de la question sur l'ordre, et ces deux fichiers.

```text
# lr06-c.service
[Unit]
Description=lr06-c : migration qui echoue

[Service]
Type=oneshot
ExecStart=/bin/sh -c "echo migration; sleep 3; exit 1"

# lr06-web.service
[Unit]
Description=lr06-web : a besoin de c, aimerait b
Requires=lr06-c.service
After=lr06-c.service
Wants=lr06-b.service
After=lr06-b.service

[Service]
ExecStart=/bin/sleep 600
```

Prédis l'état final de chacune des trois unités.

```bash
sudo systemctl daemon-reload
sudo systemctl start --no-block lr06-web; sleep 0.5; systemctl list-jobs --no-pager
```

- `--no-block` : met le job en file et rend la main sans attendre son résultat.
- `sleep 0.5` : laisse une demi-seconde à systemd pour lancer les jobs.
- `list-jobs` : affiche les jobs en file et leur état.
- `--no-pager` : écrit directement sans passer par `less`.

La sortie est celle de la section précédente. Relance maintenant la même commande sans
`--no-block`.

```bash
sudo systemctl start lr06-web; echo rc=$?
```

- `echo rc=$?` : affiche le code de retour de `systemctl start`.

```console
A dependency job for lr06-web.service failed. See 'journalctl -xe' for details.
rc=1
```

```bash
systemctl --failed --no-pager
```

- `--failed` : ne liste que les unités en échec ; `--no-pager` écrit sans passer par `less`.

```console
  UNIT             LOAD   ACTIVE SUB    DESCRIPTION
● lr06-c.service   loaded failed failed lr06-c : migration qui echoue
```

`lr06-web` n'apparaît pas en échec : elle est simplement `inactive`, puisque son
processus n'a jamais été lancé. C'est `lr06-c` qu'il faut regarder. Nettoie avec
`sudo systemctl stop lr06-b` et `sudo systemctl reset-failed`.

## Idée reçue

« Si un service requis échoue, systemd arrête tout ce qui en dépend. » Il n'empêche que
les démarrages ordonnés après lui, dans la même transaction. Une unité déjà active n'est
arrêtée que par un arrêt explicite de sa dépendance, ou, avec `BindsTo=`, par son arrêt
inattendu.

## Relances probables

- **Un job reste bloqué dans `list-jobs`, que fais-tu ?** `systemctl list-jobs --after`
  montre quel autre job il attend, ce qui remonte jusqu'à l'unité lente ; `systemctl
  cancel` suivi du numéro retire un job de la file.
- **Que montre `systemctl status` d'une unité au résultat `dependency` ?** Une unité
  `inactive (dead)` et la ligne « Dependency failed for » ; la cause est dans l'unité
  requise, voir [[sysd-panne-service]].
- **Qu'est-ce qui fixe la cible atteinte au démarrage ?** Le lien `default.target`,
  modifiable avec `systemctl set-default`, ou `systemd.unit=` sur la ligne de commande du
  noyau.

## Sources

- #link https://man7.org/linux/man-pages/man1/systemctl.1.html#COMMANDS — systemctl(1), « Commands » : `start` met des jobs en file, `list-jobs` et `--after`, `cancel`, `--failed`, `set-default`.
- #link https://man7.org/linux/man-pages/man1/systemctl.1.html#OPTIONS — systemctl(1), « Options » : `--no-block` n'attend pas la fin du job ; et `list-jobs --after` ou `cancel` dans « Commands ».
- #link https://man7.org/linux/man-pages/man5/systemd.unit.5.html#[UNIT]_SECTION_OPTIONS — systemd.unit(5), `Requires=` : l'unité n'est pas démarrée si une dépendance échoue et qu'elle est ordonnée `After=` elle.
- #link https://man7.org/linux/man-pages/man5/org.freedesktop.systemd1.5.html#THE_MANAGER_OBJECT — org.freedesktop.systemd1(5), « The Manager Object » : la méthode D-Bus `StartUnit()` met en file un job `start` et ceux de ses dépendances.
- #link https://man7.org/linux/man-pages/man1/systemd.1.html#UNITS — systemd(1), « Units » : jobs, transactions, détection des cycles d'ordre et retrait d'un job pour les casser.
- #link https://man7.org/linux/man-pages/man7/systemd.special.7.html#UNITS_MANAGED_BY_THE_SYSTEM_SERVICE_MANAGER — systemd.special(7) : `default.target`, l'unité démarrée au boot.
