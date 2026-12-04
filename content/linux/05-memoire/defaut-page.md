---
id: mem-defaut-page
titre: "Qu'est-ce qu'un défaut de page, mineur ou majeur ?"
niveau: 2
tags: [memoire, defaut-de-page, copie-sur-ecriture, perf]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu vois le défaut de page comme un mécanisme normal, pas comme une
erreur, et que tu sais lequel coûte cher. Il attend l'allocation paresseuse, la copie sur
écriture après `fork`, la différence entre une page déjà en mémoire et une page à lire sur
disque, et le cas où le défaut se termine en SIGSEGV. Confondre défaut de page et
segmentation fault est la réponse qui inquiète.

## Réponse en 30 secondes

Un défaut de page est l'exception que lève le processeur quand une adresse n'a pas de
traduction valide dans la table des pages. Le noyau prend la main et regarde si l'adresse
appartient à une région du processus. Si oui, il attache un cadre et l'instruction reprend :
c'est le cas normal, à la première écriture dans une zone allouée ou après un `fork`. Le
défaut est mineur quand la page est déjà en RAM, dans le cache ou à copier, et coûte
quelques microsecondes. Il est majeur quand il faut lire le disque ou le swap, ce qui coûte
des millisecondes. Si l'adresse n'appartient à aucune région, le noyau envoie SIGSEGV.

## Comprendre

Dans la VM de labo, un petit programme projette un fichier de 200 Mio et lit un octet dans
chacune de ses 51 200 pages. Avant le premier passage, on demande au noyau d'oublier ce
fichier de son cache. On compte les défauts avec `perf stat`.

```console
 Performance counter stats for 'python3 lire.py partage':

             52031      page-faults
               831      minor-faults
             51200      major-faults

       2.540179676 seconds time elapsed
```

Au second passage, le fichier est en cache.

```console
 Performance counter stats for 'python3 lire.py partage':

              4031      page-faults
              4031      minor-faults
                 0      major-faults

       0.029292168 seconds time elapsed
```

Le premier passage fait exactement 51 200 défauts majeurs, un par page de 4 Kio, et dure
2,5 s : chaque défaut attend une lecture disque. Le second n'en fait aucun et dure 29 ms,
environ quatre-vingt-sept fois moins. Les pages sont alors dans le cache de pages, et le noyau n'a
qu'à les inscrire dans la table du processus. Il en fait même plus : à chaque défaut sur un
fichier, il installe aussi les pages voisines déjà en cache, sur 64 Kio, soit seize pages.
D'où 3 200 défauts pour le fichier, plus 831 pour Python lui-même.

```diagram
type: sequence
caption: Le défaut de page est un aller-retour vers le noyau ; seul le passage par le disque en fait un défaut majeur.
actors: [processus, MMU, noyau, cache de pages, disque]
steps:
  - processus -> MMU: lit l'adresse
  - MMU -> noyau: défaut de page, pas de traduction
  - noyau -> noyau: adresse dans une région ? sinon SIGSEGV
  - noyau -> cache de pages: la page est-elle là ?
  - cache de pages => disque: absente, lecture (défaut majeur)
  - disque --> cache de pages: page lue
  - cache de pages --> noyau: page présente (sinon mineur)
  - noyau -> MMU: inscrit la traduction
  - MMU --> processus: l'instruction reprend
```

La mémoire anonyme suit la même logique, sans disque. `malloc` d'un gros bloc ne crée
qu'une région ; le cadre n'est attaché, rempli de zéros, qu'à la première écriture dans
chaque page, par un défaut mineur. Après `fork`, l'enfant partage les cadres du parent,
marqués en lecture seule. Le programme de test le montre : un enfant qui relit 100 Mio
hérités du parent ne fait que 26 défauts, mais quand il les écrit, il en fait 25 600, un par
page, parce que chaque écriture déclenche la copie de la page. C'est la copie sur écriture,
copy-on-write.

```console
enfant, lecture de 100 Mio : 26 défauts mineurs, 0 majeurs
enfant, écriture de 100 Mio : 25600 défauts mineurs, 0 majeurs
```

Un défaut majeur vient donc d'une lecture de fichier pas encore en cache, ou d'une page
anonyme partie au swap. Quelques-uns au démarrage sont normaux ; un flux continu signale que
la mémoire manque et que le noyau relit sans cesse ce qu'il vient de jeter, voir [[mem-psi]].

## Vérifie-le toi-même

Crée deux scripts : l'un projette un fichier et en lit chaque page, l'autre retire ce
fichier du cache. Le fichier `/srv/lr05/partage` de 200 Mio vient de [[mem-vsz-rss-pss]].

```bash
cat > /srv/lr05/lire.py <<'EOF'
import mmap, sys
f = open(sys.argv[1], "rb")
m = mmap.mmap(f.fileno(), 0, prot=mmap.PROT_READ)
m.madvise(mmap.MADV_RANDOM)
total = sum(m[i] for i in range(0, len(m), 4096))
EOF
cat > /srv/lr05/oublie.py <<'EOF'
import os, sys
fd = os.open(sys.argv[1], os.O_RDONLY)
os.posix_fadvise(fd, 0, 0, os.POSIX_FADV_DONTNEED)
EOF
```

- `m.madvise(mmap.MADV_RANDOM)` : annonce un accès aléatoire, ce qui coupe la lecture
  anticipée ; sans cela, le noyau lit le fichier par gros blocs et un seul défaut majeur
  apparaît.
- `os.posix_fadvise(…, POSIX_FADV_DONTNEED)` : demande au noyau de retirer du cache les
  pages propres de ce seul fichier, sans toucher au reste du système.

Prédis le nombre de défauts majeurs du premier passage, puis du second.

```bash
cd /srv/lr05; python3 oublie.py partage; sudo perf stat -e page-faults,minor-faults,major-faults python3 lire.py partage; sudo perf stat -e page-faults,minor-faults,major-faults python3 lire.py partage
```

- `perf stat` : lance la commande et affiche des compteurs à la fin.
- `-e page-faults,minor-faults,major-faults` : choisit les trois compteurs de défauts de
  page du noyau.

Les deux sorties sont celles de « Comprendre ». Passe à la copie sur écriture avec ce
programme, qui remplit 100 Mio puis appelle `fork`.

```bash
cat > /srv/lr05/cow.py <<'EOF'
import os, resource
b = bytearray(100 * 2**20)
for i in range(0, len(b), 4096):
    b[i] = 1
pid = os.fork()
if pid == 0:
    def fautes():
        r = resource.getrusage(resource.RUSAGE_SELF)
        return r.ru_minflt, r.ru_majflt
    d = fautes()
    s = sum(b[i] for i in range(0, len(b), 4096))
    l = fautes()
    for i in range(0, len(b), 4096):
        b[i] = 2
    e = fautes()
    print(f"enfant, lecture de 100 Mio : {l[0]-d[0]} défauts mineurs, {l[1]-d[1]} majeurs", flush=True)
    print(f"enfant, écriture de 100 Mio : {e[0]-l[0]} défauts mineurs, {e[1]-l[1]} majeurs", flush=True)
    os._exit(0)
os.wait()
EOF
python3 /srv/lr05/cow.py
```

- `resource.getrusage(resource.RUSAGE_SELF)` : lit les compteurs du processus, dont
  `ru_minflt` et `ru_majflt`, les défauts mineurs et majeurs.

Termine par le cas où le défaut ne se résout pas : une lecture à l'adresse 0, qui
n'appartient à aucune région.

```bash
python3 -c "import ctypes; ctypes.string_at(0)"; echo "code de sortie : $?"
```

- `python3 -c` : exécute le code Python passé en argument.
- `ctypes.string_at(0)` : lit la mémoire à l'adresse 0.
- `$?` : le code de retour de la commande précédente.

```console
bash: line 1: 18856 Segmentation fault      python3 -c "import ctypes; ctypes.string_at(0)"
code de sortie : 139
```

Le code 139 vaut 128 plus 11, le numéro de SIGSEGV : le noyau a tué le processus par ce
signal.

## Idée reçue

« Beaucoup de défauts de page, c'est un problème de mémoire. » Les défauts mineurs sont la
manière normale dont Linux donne de la mémoire : un programme qui démarre en fait des
milliers. Seuls les défauts majeurs coûtent, et seulement quand ils durent. Un compteur de
défauts global, sans distinction, ne dit rien.

## Relances probables

- **Comment suivre les défauts d'un processus déjà lancé ?** `ps -o pid,min_flt,maj_flt
  -p PID` affiche ses compteurs cumulés ; lancé deux fois à quelques secondes d'écart, il
  donne le débit.
- **Pourquoi un démarrage à froid est-il lent après un redémarrage ?** Le cache de pages est
  vide : chaque bibliothèque et chaque fichier lu déclenche des défauts majeurs jusqu'à ce
  que le cache soit chaud.
- **Que se passe-t-il quand l'écriture ne trouve aucun cadre libre ?** Le noyau récupère de
  la mémoire, et s'il n'y parvient pas, il réveille l'OOM killer, voir [[mem-oom-killer]].

## Sources

- #link https://docs.kernel.org/admin-guide/mm/concepts.html#anonymous-memory — Concepts overview, « Anonymous Memory » : une région anonyme n'a d'abord aucun cadre ; la lecture pointe vers une page de zéros, l'écriture alloue une page physique.
- #link https://man7.org/linux/man-pages/man2/fork.2.html#NOTES — fork(2), NOTES : fork() utilise des pages en copie sur écriture ; seul le coût des tables des pages est payé au moment du fork.
- #link https://man7.org/linux/man-pages/man2/madvise.2.html#DESCRIPTION — madvise(2), `MADV_RANDOM` : accès aléatoire attendu, la lecture anticipée devient moins utile.
- #link https://man7.org/linux/man-pages/man2/posix_fadvise.2.html#DESCRIPTION — posix_fadvise(2), `POSIX_FADV_DONTNEED` : le noyau tente de libérer les pages en cache de la plage indiquée.
- #link https://git.kernel.org/pub/scm/linux/kernel/git/stable/linux.git/tree/mm/memory.c?h=linux-6.12.y — Code du noyau 6.12, mm/memory.c : `fault_around_pages` vaut 65536 octets divisés par la taille de page, et `do_read_fault` installe d'abord les pages voisines déjà en cache.
- #link https://man7.org/linux/man-pages/man1/ps.1.html#STANDARD_FORMAT_SPECIFIERS — ps(1), `min_flt` et `maj_flt` : nombre de défauts de page mineurs et majeurs du processus.
- #link https://man7.org/linux/man-pages/man7/signal.7.html#DESCRIPTION — signal(7) : SIGSEGV, « Invalid memory reference », numéro 11 sur x86.
- #link https://man7.org/linux/man-pages/man1/bash.1.html#EXIT_STATUS — bash(1), « EXIT STATUS » : une commande tuée par le signal fatal N renvoie 128 + N.
