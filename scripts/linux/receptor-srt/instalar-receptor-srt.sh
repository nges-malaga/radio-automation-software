#!/usr/bin/env bash
# OmniCaster Receptor SRT: instala en un Ubuntu 22.04/24.04 (o Debian 12) el
# servicio que recibe por SRT la señal de OmniCaster y la saca por la tarjeta
# de sonido hacia el emisor FM (o la vuelve a servir por HTTP en la red local).
#
# Uso (como root):
#   curl -fsSL https://raw.githubusercontent.com/nges-malaga/radio-automation-software/main/scripts/linux/receptor-srt/instalar-receptor-srt.sh -o instalar-receptor-srt.sh
#   sudo bash instalar-receptor-srt.sh
#
# Ajustes de la primera instalación (variables de entorno; luego, en
# /etc/omnicaster-receptor.conf):
#   SERVIDOR=vps.midominio.com MODO=caller PUERTO=9710 CLAVE="..." SALIDA=tarjeta TARJETA=default
# Si se vuelve a ejecutar, actualiza el programa y no toca la configuración.

set -euo pipefail

REPO="nges-malaga/radio-automation-software"
RAW="https://raw.githubusercontent.com/$REPO/main/scripts/linux/receptor-srt"
USUARIO="receptor"
CONF=/etc/omnicaster-receptor.conf
BIN=/usr/local/bin/omnicaster-receptor
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

say() { printf '\n\033[1;34m==> %s\033[0m\n' "$*"; }
die() { printf '\n\033[1;31mERROR: %s\033[0m\n' "$*" >&2; exit 1; }

[ "$(id -u)" -eq 0 ] || die "Ejecútalo como root (sudo bash $0)"
command -v apt-get >/dev/null || die "Este script es para Ubuntu/Debian (apt)"

say "Paquetes (FFmpeg con SRT, ALSA)"
export DEBIAN_FRONTEND=noninteractive
apt-get update
apt-get install -y --no-install-recommends ffmpeg alsa-utils curl ca-certificates
ffmpeg -hide_banner -protocols 2>/dev/null | grep -qw srt \
  || die "El FFmpeg de este sistema no trae SRT (libsrt). Usa Ubuntu 22.04 o posterior."

say "Programa del receptor"
if [ -f "$HERE/omnicaster-receptor" ]; then
  install -m 755 "$HERE/omnicaster-receptor" "$BIN"
else
  curl -fsSL "$RAW/omnicaster-receptor" -o "$BIN"
  chmod 755 "$BIN"
fi

say "Usuario del servicio ($USUARIO, grupo audio)"
id "$USUARIO" >/dev/null 2>&1 || useradd --system --home /var/lib/omnicaster-receptor --create-home --shell /usr/sbin/nologin "$USUARIO"
usermod -aG audio "$USUARIO"
install -d -o "$USUARIO" -g "$USUARIO" /var/lib/omnicaster-receptor/respaldo

if [ ! -f "$CONF" ]; then
  say "Configuración inicial ($CONF)"
  # Se escribe entre comillas simples: la clave puede llevar cualquier carácter.
  q() { printf "'%s'" "$(printf '%s' "$1" | sed "s/'/'\\\\''/g")"; }
  cat > "$CONF" <<EOF
# OmniCaster Receptor SRT. Tras cambiar algo:
#   sudo systemctl restart omnicaster-receptor

# caller: este equipo llama a OmniCaster (OmniCaster en modo listener). Es lo
#   normal: el VPS tiene IP pública y aquí no hay que abrir puertos.
# listener: este equipo espera la llamada de OmniCaster (abre el puerto UDP).
MODO=$(q "${MODO:-caller}")
# Dirección de OmniCaster (solo en caller)
SERVIDOR=$(q "${SERVIDOR:-}")
PUERTO=$(q "${PUERTO:-9710}")
# Latencia SRT en ms: la misma que en OmniCaster (por internet, 3-4 veces el ping)
LATENCIA_MS=$(q "${LATENCIA_MS:-500}")
# Clave de cifrado (10 a 64 caracteres), la misma que en OmniCaster. Vacía = sin cifrar
CLAVE=$(q "${CLAVE:-}")
# Solo para servidores SRT de terceros que lo pidan (con OmniCaster, vacío)
STREAM_ID=$(q "${STREAM_ID:-}")

# tarjeta: sale por la tarjeta de sonido (TARJETA; ver: omnicaster-receptor tarjetas)
# http: se sirve en MP3 en http://ESTE-EQUIPO:HTTP_PUERTO/directo (un solo oyente,
#   p. ej. el equipo del emisor que pide un stream)
SALIDA=$(q "${SALIDA:-tarjeta}")
TARJETA=$(q "${TARJETA:-default}")
HTTP_PUERTO=$(q "${HTTP_PUERTO:-8000}")
HTTP_BITRATE=$(q "${HTTP_BITRATE:-192}")

# Respaldo sin señal: un archivo, una carpeta (se mezclan sus audios) o la URL de un
# stream (http://servidor:8000/montaje). Vacío = silencio
RESPALDO=$(q "${RESPALDO:-/var/lib/omnicaster-receptor/respaldo}")
# Cada cuántos segundos de respaldo se vuelve a probar la señal
RESPALDO_SEG=$(q "${RESPALDO_SEG:-60}")
EOF
fi
chown root:"$USUARIO" "$CONF"
chmod 640 "$CONF"

say "Servicio (arranca solo y se reinicia si falla)"
cat > /etc/systemd/system/omnicaster-receptor.service <<EOF
[Unit]
Description=OmniCaster Receptor SRT
Wants=network-online.target
After=network-online.target sound.target

[Service]
User=$USUARIO
Group=$USUARIO
SupplementaryGroups=audio
ExecStart=$BIN
RuntimeDirectory=omnicaster-receptor
RuntimeDirectoryMode=0755
Restart=always
RestartSec=3
Nice=-5

[Install]
WantedBy=multi-user.target
EOF
systemctl daemon-reload
systemctl enable omnicaster-receptor >/dev/null
systemctl restart omnicaster-receptor

# Cortafuegos: solo si está activo
if command -v ufw >/dev/null && ufw status 2>/dev/null | grep -q "Status: active"; then
  # shellcheck disable=SC1090
  . "$CONF"
  [ "${MODO:-caller}" = listener ] && ufw allow "${PUERTO:-9710}/udp" >/dev/null && echo "Abierto ${PUERTO:-9710}/udp (SRT)"
  [ "${SALIDA:-tarjeta}" = http ] && ufw allow "${HTTP_PUERTO:-8000}/tcp" >/dev/null && echo "Abierto ${HTTP_PUERTO:-8000}/tcp (HTTP)"
fi

say "Listo"
cat <<EOF
Configuración: sudo nano $CONF   (y luego: sudo systemctl restart omnicaster-receptor)
Estado:        omnicaster-receptor estado
Registro:      journalctl -u omnicaster-receptor -f
Tarjetas:      omnicaster-receptor tarjetas
Respaldo:      copia audios en /var/lib/omnicaster-receptor/respaldo
EOF
grep -qE "^SERVIDOR=''" "$CONF" && grep -qE "^MODO='caller'" "$CONF" \
  && printf '\n\033[1;33mFalta SERVIDOR en %s: hasta entonces no recibe nada.\033[0m\n' "$CONF"
exit 0
