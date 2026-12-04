#!/bin/bash
# Monte la VM de référence du labo Linux de sysbank : « sb-linux », Debian 13 « trixie »,
# 2 vCPU, 2 Gio de RAM, disque 10 Gio, sous libvirt (qemu:///system), réseau NAT « default ».
#
#   cache/debian-13-genericcloud-amd64-<date>.qcow2   image officielle téléchargée, vérifiée
#        └─ sb-linux-propre.qcow2   état propre figé (outils et comptes installés), jamais modifié
#             ├─ sb-linux.qcow2            disque de la référence (copie sur écriture)
#             └─ sb-linux-<préfixe>.qcow2  disques des clones jetables (clone.sh)
#
# Usage :
#   ./up.sh            monte ce qui manque, ne détruit rien (relançable à volonté)
#   ./up.sh --reset    remet la référence dans l'état propre (efface tout ce qui y a été fait)
#   ./up.sh --rebuild  reconstruit l'état propre depuis l'image (refuse s'il reste des clones)
#
# L'état propre joue le rôle d'un instantané « propre » : on y revient en recréant le disque
# de copie sur écriture (--reset), et les clones s'y adossent sans dépendre de la référence.
set -eu
. "$(dirname "$0")/commun.sh"

MODE=monte
case "${1:-}" in
  "") ;;
  --reset) MODE=reset ;;
  --rebuild) MODE=rebuild ;;
  *) meurt "usage : $0 [--reset | --rebuild]" ;;
esac

for c in virsh virt-install qemu-img cloud-localds ssh ssh-keygen curl sha512sum; do
  command -v "$c" >/dev/null 2>&1 || meurt "$c est requis"
done
[ -e /dev/kvm ] || meurt "/dev/kvm absent : pas d'accélération KVM"
reseau_pret

# Clé ssh du labo : ed25519 (-t), sans phrase de passe (-N ""), commentaire neutre (-C).
if [ ! -f "$CLE" ]; then
  mkdir -p "$(dirname "$CLE")"
  chmod 700 "$(dirname "$CLE")"
  ssh-keygen -q -t ed25519 -N "" -C sysbank-labo -f "$CLE"
fi

# Téléchargement unique de l'image, contrôlé par la somme SHA512 publiée par Debian.
# curl -f : échoue sur une erreur HTTP ; -sS : silencieux sauf erreur ; -L : suit les
# redirections vers le miroir ; -o : fichier de sortie.
if ! sudo test -f "$CACHE"; then
  sudo mkdir -p "$(dirname "$CACHE")"
  echo "téléchargement de $IMAGE"
  sudo curl -fsSL -o "$CACHE.part" "$URL"
  echo "$SHA512  $CACHE.part" | sha512sum -c --quiet - || {
    sudo rm -f "$CACHE.part"; meurt "somme SHA512 fausse : image rejetée"; }
  sudo mv "$CACHE.part" "$CACHE"
fi

TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT

# Paquets installés dans l'état propre (noms vérifiés dans Debian 13 trixie).
PAQUETS="strace ltrace gdb procps psmisc sysstat iotop-c linux-perf bpftrace stress-ng
lsof acl attr util-linux e2fsprogs xfsprogs lvm2 cryptsetup systemd-container sudo
man-db manpages manpages-dev less file tree htop libcap2-bin numactl bash-completion
python3 qemu-guest-agent"

construit_propre() {
  [ -z "$(clones)" ] || meurt "des clones s'appuient sur l'état propre : lance drop.sh d'abord"
  echo "construction de l'état propre (installation des paquets, quelques minutes)"
  supprime "$REF"
  sudo rm -f "$PROPRE"
  # Disque de construction, adossé à l'image téléchargée (qui reste intacte).
  sudo qemu-img create -q -f qcow2 -b "$CACHE" -F qcow2 "$DISQUES/$REF.qcow2" 10G
  amorce_commune "$TMP" "$REF"
  {
    # Le groupe dev n'est créé qu'ici : redéclaré à chaque démarrage depuis l'état propre,
    # il ferait signaler à cloud-init un groupe déjà existant.
    printf 'groups:\n  - dev\n'
    echo "package_update: true"
    echo "packages:"
    for p in $PAQUETS; do echo "  - $p"; done
    cat <<'EOF'
write_files:
  # Journal persistant (Storage=persistent) : les journaux survivent au redémarrage, ce qu'il
  # faut pour journalctl -b -1 après un démarrage cassé. Taille plafonnée à 200 Mo.
  - path: /etc/systemd/journald.conf.d/sysbank.conf
    content: |
      [Journal]
      Storage=persistent
      SystemMaxUse=200M
runcmd:
  - [mkdir, -p, /var/log/journal]
  - [systemctl, restart, systemd-journald]
  # sysstat : collecte des statistiques toutes les 10 minutes, pour sar.
  - [sed, -i, 's/^ENABLED=.*/ENABLED="true"/', /etc/default/sysstat]
  - [systemctl, enable, --now, sysstat]
EOF
  } >>"$TMP/user-data"
  fabrique_iso "$TMP" "$DISQUES/$REF-seed.iso"
  cree_vm "$REF" 2048
  attend_ssh "$REF" 600
  ip=$(adresse "$REF")
  attend_cloudinit "$REF"
  # dpkg-query -W : échoue si l'un des paquets n'est pas installé.
  ssh "${SSH_OPTS[@]}" "admin@$ip" dpkg-query -W $PAQUETS >/dev/null \
    || meurt "paquets manquants dans $REF"
  # Nettoyage avant de figer : cache apt, état et journaux de cloud-init, identifiant de
  # machine vidé (chaque VM issue de l'état propre en tire un neuf au démarrage, comme
  # l'image Debian d'origine), journaux de la construction effacés.
  ssh "${SSH_OPTS[@]}" "admin@$ip" 'sudo sh -c "apt-get clean && cloud-init clean --logs \
    && truncate -s 0 /etc/machine-id && rm -f /var/lib/dbus/machine-id \
    && rm -rf /var/log/journal/* && sync"'
  arrete "$REF"
  # Fige l'état propre : copie aplatie (sans image de base), indépendante du cache.
  # qemu-img convert -O qcow2 : format de sortie ; -q : silencieux.
  sudo qemu-img convert -q -O qcow2 "$DISQUES/$REF.qcow2" "$PROPRE"
  sudo chmod 0644 "$PROPRE"
  supprime "$REF"
  echo "état propre figé : $PROPRE"
}

if [ "$MODE" = rebuild ] || ! sudo test -f "$PROPRE"; then
  construit_propre
fi

if [ "$MODE" != monte ] || ! existe "$REF"; then
  supprime "$REF"
  disque_cow "$REF"
  amorce_commune "$TMP" "$REF"
  fabrique_iso "$TMP" "$DISQUES/$REF-seed.iso"
  cree_vm "$REF" 2048
  echo "$REF créée depuis l'état propre"
elif [ "$(virsh domstate "$REF")" != running ]; then
  virsh start "$REF" >/dev/null
  echo "$REF démarrée"
fi

attend_ssh "$REF" 300
attend_cloudinit "$REF"
echo "$REF prête : $(dirname "$0")/x.sh -- uname -a"
