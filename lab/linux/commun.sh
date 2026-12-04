#!/bin/bash
# Réglages et fonctions partagés par up.sh, x.sh, clone.sh, drop.sh et down.sh.
# Ce fichier ne se lance pas : les autres scripts le chargent avec « . commun.sh ».

# Connexion libvirt : l'instance système, celle des VM gérées par le service libvirtd.
# Un membre du groupe libvirt y a accès sans sudo.
export LIBVIRT_DEFAULT_URI=qemu:///system

LAB="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
CLE="$LAB/.cle/id_ed25519"          # clé ssh propre au labo (ignorée par git)

# Image cloud officielle Debian 13 « trixie », variante genericcloud (noyau « cloud » réduit,
# pour VM), publication datée : la même image à chaque reconstruction. Pour changer de
# publication, prendre un dossier daté de https://cloud.debian.org/images/cloud/trixie/
# et recopier la somme de son fichier SHA512SUMS.
PUBLICATION=20261130-2678
IMAGE="debian-13-genericcloud-amd64-$PUBLICATION.qcow2"
URL="https://cloud.debian.org/images/cloud/trixie/$PUBLICATION/$IMAGE"
SHA512=f5bb8e84eb2b99de53f38b2cfaad68364bdcebace3007235c367678f03b628d18b09fc20ee214c25c85a6f3e6eb4cdb68fce9978337e8939ca1f35d76ecf8407

# Disques : sous /var/lib/libvirt/images, que qemu (utilisateur libvirt-qemu) peut lire,
# contrairement au dossier personnel. Ces fichiers appartiennent à root : on les crée avec sudo.
DISQUES=/var/lib/libvirt/images/sysbank
CACHE="$DISQUES/cache/$IMAGE"        # téléchargement vérifié, jamais modifié ni supprimé
PROPRE="$DISQUES/sb-linux-propre.qcow2"  # état propre figé : base de la référence et des clones

REF=sb-linux                          # nom de la VM de référence
RESEAU=default                        # réseau NAT de libvirt (192.168.122.0/24 d'ordinaire)
MAX_CLONES=3

# Options ssh : aucun fichier de configuration (-F /dev/null : ni ~/.ssh/config ni
# /etc/ssh/ssh_config, dont le SendEnv LANG LC_* transmettrait la langue de l'hôte),
# la clé du labo seulement (-i, IdentitiesOnly), aucune question (BatchMode),
# pas de contrôle ni d'enregistrement de l'empreinte de la VM (elle change à chaque
# recréation : StrictHostKeyChecking=no, UserKnownHostsFile=/dev/null), pas d'avertissement
# (LogLevel=ERROR), abandon après 5 s si la VM ne répond pas (ConnectTimeout).
SSH_OPTS=(-F /dev/null -i "$CLE" -o IdentitiesOnly=yes -o BatchMode=yes
  -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null
  -o LogLevel=ERROR -o ConnectTimeout=5)

meurt() { echo "$*" >&2; exit 1; }

# Vrai si la VM $1 est définie dans libvirt.
existe() { virsh dominfo "$1" >/dev/null 2>&1; }

# Adresse IPv4 de la VM $1, lue dans les baux DHCP du réseau libvirt (--source lease) ;
# à défaut, demandée à l'agent invité qemu-guest-agent (--source agent). Vide si inconnue.
adresse() {
  local src ip
  for src in lease agent; do
    ip=$(virsh domifaddr "$1" --source "$src" 2>/dev/null \
      | awk '$3 == "ipv4" && $4 !~ /^127\./ { sub(/\/.*/, "", $4); print $4; exit }')
    [ -n "$ip" ] && { echo "$ip"; return 0; }
  done
  return 1
}

# Attend que la VM $1 réponde en ssh (au plus $2 secondes, 300 par défaut).
attend_ssh() {
  local vm="$1" fin=$((SECONDS + ${2:-300})) ip
  while [ "$SECONDS" -lt "$fin" ]; do
    if ip=$(adresse "$vm") && ssh "${SSH_OPTS[@]}" "admin@$ip" true 2>/dev/null; then
      return 0
    fi
    sleep 3
  done
  meurt "$vm ne répond pas en ssh"
}

# Attend la fin de cloud-init dans la VM $1. cloud-init status --wait rend 0 (réussi),
# 1 (échec) ou 2 (réussi avec avertissements récupérables) : seul 1 arrête le script.
attend_cloudinit() {
  local rc=0
  ssh "${SSH_OPTS[@]}" "admin@$(adresse "$1")" cloud-init status --wait >/dev/null || rc=$?
  case "$rc" in
    0) ;;
    2) echo "cloud-init : avertissements dans $1 (cloud-init status --long)" >&2 ;;
    *) meurt "cloud-init a échoué dans $1 (voir /var/log/cloud-init-output.log)" ;;
  esac
}

# Arrête proprement la VM $1 (ACPI), puis de force après 90 s.
arrete() {
  local vm="$1" fin=$((SECONDS + 90))
  [ "$(virsh domstate "$vm" 2>/dev/null)" = "running" ] || return 0
  virsh shutdown "$vm" >/dev/null
  while [ "$SECONDS" -lt "$fin" ]; do
    [ "$(virsh domstate "$vm" 2>/dev/null)" = "shut off" ] && return 0
    sleep 2
  done
  virsh destroy "$vm" >/dev/null
}

# Supprime la VM $1 et ses disques (le disque de travail et son amorce cloud-init).
supprime() {
  local vm="$1"
  if existe "$vm"; then
    virsh destroy "$vm" >/dev/null 2>&1 || true
    # --nvram : supprime aussi l'éventuel fichier de variables UEFI.
    virsh undefine "$vm" --nvram >/dev/null 2>&1 || virsh undefine "$vm" >/dev/null
  fi
  sudo rm -f "$DISQUES/$vm.qcow2" "$DISQUES/$vm-seed.iso"
}

# Liste des clones définis (sb-linux-<préfixe>).
clones() { virsh list --all --name | grep "^$REF-." || true; }

# Écrit dans le dossier $1 l'amorce cloud-init de démarrage d'une VM nommée $2 : comptes,
# clé, réseau. Utilisée pour la référence et pour chaque clone, à partir de l'état propre.
# Les paquets ne s'y trouvent pas : ils sont déjà dans l'état propre.
amorce_commune() {
  local d="$1" vm="$2" pub
  pub=$(cat "$CLE.pub")
  # meta-data : instance-id neuf à chaque création, pour que cloud-init régénère les clés
  # d'hôte ssh (module ssh, ssh_deletekeys) au lieu de toutes les VM partageant les mêmes.
  printf 'instance-id: %s-%s\nlocal-hostname: labo\n' "$vm" "$(date +%s)" >"$d/meta-data"
  # network-config (format v2 de netplan) : DHCP sur toute interface en* quelle que soit son
  # adresse MAC (un clone a une MAC neuve) ; identifiant DHCP = la MAC, pour que deux VM
  # issues du même disque n'obtiennent jamais le même bail.
  cat >"$d/network-config" <<'EOF'
version: 2
ethernets:
  principal:
    match:
      name: "en*"
    dhcp4: true
    dhcp-identifier: mac
EOF
  cat >"$d/user-data" <<EOF
#cloud-config
hostname: labo
fqdn: labo
manage_etc_hosts: true
timezone: UTC
locale: C.UTF-8
ssh_pwauth: false
users:
  - name: admin
    gecos: Administrateur du labo
    shell: /bin/bash
    groups: [adm, systemd-journal]
    sudo: "ALL=(ALL) NOPASSWD:ALL"
    lock_passwd: true
    ssh_authorized_keys: ["$pub"]
  - name: alice
    shell: /bin/bash
    groups: [dev]
    lock_passwd: true
    ssh_authorized_keys: ["$pub"]
  - name: bob
    shell: /bin/bash
    lock_passwd: true
    ssh_authorized_keys: ["$pub"]
EOF
}

# Fabrique l'image ISO d'amorce cloud-init $2 à partir du dossier $1.
# cloud-localds -N : ajoute le fichier network-config à la source NoCloud.
fabrique_iso() {
  local d="$1" iso="$2"
  cloud-localds -N "$d/network-config" "$d/seed.iso" "$d/user-data" "$d/meta-data"
  # install -m 0644 : copie avec les droits rw-r--r--, lisible par qemu.
  sudo install -m 0644 "$d/seed.iso" "$iso"
}

# Crée la VM $1 (mémoire $2 Mio) sur le disque et l'amorce déjà présents dans $DISQUES.
cree_vm() {
  local vm="$1" mem="$2"
  # --import : démarre sur le disque existant, sans installateur ; --osinfo debian13 :
  #   réglages adaptés (virtio) ; --cpu host-passthrough : le processeur de l'hôte tel quel,
  #   compteurs matériels compris (perf stat) ; --disk ... bus=virtio : disque /dev/vda ;
  #   device=cdrom : l'amorce cloud-init en lecteur CD ; --network network=default :
  #   le réseau NAT de libvirt ; --graphics none : pas d'écran à afficher, console série
  #   seulement ; --video vga : une carte vidéo quand même, car sans elle le chargeur GRUB
  #   de l'image Debian redémarre en boucle (constaté le 2026-12-04 sous qemu 8.2) ;
  #   --noautoconsole : ne pas s'y attacher. Sans --autostart, la VM ne démarre pas avec l'hôte.
  virt-install --name "$vm" --memory "$mem" --vcpus 2 --cpu host-passthrough \
    --osinfo debian13 --import \
    --disk "path=$DISQUES/$vm.qcow2,format=qcow2,bus=virtio" \
    --disk "path=$DISQUES/$vm-seed.iso,device=cdrom" \
    --network "network=$RESEAU,model=virtio" \
    --graphics none --video vga --noautoconsole >/dev/null
}

# Crée le disque de travail de la VM $1 : 10 Gio en copie sur écriture au-dessus de l'état
# propre. Rien n'est écrit dans l'état propre : les écritures vont dans ce fichier-là.
# -f qcow2 : format du nouveau disque ; -b : image de base ; -F qcow2 : format de la base.
disque_cow() {
  sudo qemu-img create -q -f qcow2 -b "$PROPRE" -F qcow2 "$DISQUES/$1.qcow2" 10G
}

# Vérifie que le réseau libvirt existe et tourne ; le démarre sinon (et le dit).
reseau_pret() {
  virsh net-info "$RESEAU" >/dev/null 2>&1 || meurt "réseau libvirt « $RESEAU » absent"
  if ! virsh net-info "$RESEAU" | grep -q '^Active: *yes'; then
    virsh net-start "$RESEAU" >/dev/null
    echo "réseau libvirt « $RESEAU » démarré"
  fi
}
