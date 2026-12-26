#!/usr/bin/env bash
# OmniCaster en un VPS (equipo de relevo): convierte un Ubuntu 24.04 (o
# Debian 12) recién instalado, sin pantalla ni tarjeta de sonido, en un
# OmniCaster que emite siempre y se maneja desde el navegador.
#
#   - Pantalla virtual (Xvfb) con OmniCaster dentro; se vuelve a abrir si se
#     cierra o se cuelga, y arranca solo al encender el VPS.
#   - Audio virtual (PipeWire): una salida muda que marca el reloj del motor.
#     Lo que se emite (Icecast, SRT…) sale del propio OmniCaster.
#   - Acceso por el navegador (noVNC) con contraseña: http://IP:6080/vnc.html
#
# Uso (como root):
#   wget -qO- cloud.ngradio.es/install/vps | sudo bash     (instrucciones en https://cloud.ngradio.es/install/vps)
# o bien:
#   curl -fsSL https://raw.githubusercontent.com/nges-malaga/radio-automation-software/main/scripts/linux/instalar-vps.sh -o instalar-vps.sh
#   sudo bash instalar-vps.sh
#
# Opciones (variables de entorno):
#   VPS_USER=radio              usuario que ejecuta OmniCaster (se crea si no existe)
#   VNC_PASSWORD=...            contraseña del acceso remoto (si no, se genera una)
#   NOVNC_LOCAL=1               noVNC solo en localhost (entrar con un túnel SSH o WireGuard)
#   SCREEN=1600x900             tamaño de la pantalla virtual
#   SRT_PORT=9720               puerto UDP en el que el estudio llamará (solo para el aviso final)
#   MIRADIO_APPIMAGE=/ruta.AppImage   usar este AppImage en vez de descargarlo

set -euo pipefail

# Todo va dentro de principal(): así bash lee el script entero antes de empezar y se puede
# ejecutar directamente desde la red (wget -qO- cloud.ngradio.es/install | sudo bash) sin que
# nada a medio camino se coma el resto del script.
principal() {

VPS_USER="${VPS_USER:-radio}"
SCREEN="${SCREEN:-1600x900}"
SRT_PORT="${SRT_PORT:-9720}"
REPO="nges-malaga/radio-automation-software"
APP_DIR="/opt/miradio"
APP="$APP_DIR/OmniCaster.AppImage"
DISPLAY_NUM=":1"

say() { printf '\n\033[1;34m==> %s\033[0m\n' "$*"; }
die() { printf '\n\033[1;31mERROR: %s\033[0m\n' "$*" >&2; exit 1; }

[ "$(id -u)" -eq 0 ] || die "Ejecútalo como administrador (con sudo delante)"
command -v apt-get >/dev/null || die "Este script es para Ubuntu/Debian (apt)"

say "Paquetes del sistema (pantalla virtual, audio virtual, FFmpeg, acceso remoto)"
export DEBIAN_FRONTEND=noninteractive
apt-get update
FUSE=libfuse2
apt-cache show libfuse2t64 >/dev/null 2>&1 && FUSE=libfuse2t64
apt-get install -y --no-install-recommends \
  xvfb openbox x11-xserver-utils x11-utils xterm dbus-x11 dbus-user-session \
  pipewire pipewire-alsa pipewire-pulse wireplumber alsa-utils \
  ffmpeg "$FUSE" curl jq ca-certificates openssl \
  x11vnc novnc websockify \
  gstreamer1.0-plugins-base gstreamer1.0-plugins-good gstreamer1.0-plugins-bad \
  gstreamer1.0-plugins-ugly gstreamer1.0-libav \
  fonts-dejavu fonts-noto-color-emoji libwebkit2gtk-4.1-0 libgtk-3-0

say "Usuario $VPS_USER"
if ! id "$VPS_USER" >/dev/null 2>&1; then
  useradd -m -s /bin/bash "$VPS_USER"
fi
for g in audio video; do
  getent group "$g" >/dev/null && usermod -aG "$g" "$VPS_USER"
done
HOME_DIR="$(getent passwd "$VPS_USER" | cut -d: -f6)"
UID_NUM="$(id -u "$VPS_USER")"
# Sus servicios (PipeWire, OmniCaster…) arrancan al encender, sin entrar nadie.
loginctl enable-linger "$VPS_USER"

say "OmniCaster (AppImage)"
mkdir -p "$APP_DIR"
if [ -n "${MIRADIO_APPIMAGE:-}" ]; then
  cp "$MIRADIO_APPIMAGE" "$APP"
else
  # La versión más reciente que tenga paquete de Linux (algunas se publican
  # solo para Windows).
  url=$(curl -fsSL "https://api.github.com/repos/$REPO/releases?per_page=30" \
    | jq -r '[.[] | select(.draft | not) | .assets[] | select(.name | endswith(".AppImage")) | .browser_download_url][0] // empty')
  [ -n "$url" ] || die "No hay ninguna versión publicada con AppImage. Publica una con Linux o usa MIRADIO_APPIMAGE=/ruta"
  echo "Descargando $url"
  curl -fL --progress-bar "$url" -o "$APP.part"
  mv "$APP.part" "$APP"
fi
chmod +x "$APP"
chown -R "$VPS_USER:$VPS_USER" "$APP_DIR"

say "Audio virtual (PipeWire)"
mkdir -p /etc/pipewire/pipewire.conf.d /etc/wireplumber/wireplumber.conf.d /etc/wireplumber/main.lua.d
# Salida por defecto muda: marca el reloj del motor (sin tarjeta de sonido).
cat > /etc/pipewire/pipewire.conf.d/50-miradio-vps.conf <<'EOF'
context.objects = [
  { factory = adapter
    args = {
      factory.name     = support.null-audio-sink
      node.name        = "miradio_silencio"
      node.description = "OmniCaster (sin tarjeta)"
      media.class      = "Audio/Sink"
      audio.position   = [ FL FR ]
      audio.rate       = 48000
      priority.session = 2000
      priority.driver  = 2000
      object.linger    = true
    }
  }
]
EOF
echo 'alsa_monitor.enabled = false' > /etc/wireplumber/main.lua.d/51-miradio.lua
cat > /etc/wireplumber/wireplumber.conf.d/51-miradio.conf <<'EOF'
wireplumber.profiles = {
  main = {
    monitor.alsa = disabled
  }
}
EOF

say "Pantalla virtual y OmniCaster como servicios"
UNIT_DIR="$HOME_DIR/.config/systemd/user"
install -d -o "$VPS_USER" -g "$VPS_USER" "$HOME_DIR/.config" "$HOME_DIR/.config/systemd" "$UNIT_DIR" \
  "$HOME_DIR/.config/openbox" "$HOME_DIR/.local" "$HOME_DIR/.local/bin" "$HOME_DIR/.vnc" \
  "$HOME_DIR/Descargas" "$HOME_DIR/Personal"

cat > "$UNIT_DIR/omnicaster-pantalla.service" <<EOF
[Unit]
Description=Pantalla virtual de OmniCaster

[Service]
ExecStart=/usr/bin/Xvfb $DISPLAY_NUM -screen 0 ${SCREEN}x24 -nolisten tcp -dpi 96
Restart=always
RestartSec=2

[Install]
WantedBy=default.target
EOF

# OmniCaster dentro de un gestor de ventanas mínimo; se reabre si se cierra.
cat > "$HOME_DIR/.local/bin/omnicaster-vps" <<EOF
#!/usr/bin/env bash
export DISPLAY=$DISPLAY_NUM
# Sin tarjeta gráfica: dibujo por software (WebKit)
export WEBKIT_DISABLE_COMPOSITING_MODE=1
export WEBKIT_DISABLE_DMABUF_RENDERER=1
export LIBGL_ALWAYS_SOFTWARE=1
# El AppImage sin FUSE si el VPS no lo permite
export APPIMAGE_EXTRACT_AND_RUN=1
for i in \$(seq 1 50); do xdpyinfo >/dev/null 2>&1 && break; sleep 0.2; done
xsetroot -solid "#1c222e"
openbox &
while true; do
  "$APP" >>"\$HOME/miradio.log" 2>&1
  sleep 2
done
EOF
chmod +x "$HOME_DIR/.local/bin/omnicaster-vps"

cat > "$UNIT_DIR/omnicaster.service" <<EOF
[Unit]
Description=OmniCaster (relevo)
After=omnicaster-pantalla.service pipewire.service wireplumber.service
Requires=omnicaster-pantalla.service
Wants=pipewire.service wireplumber.service pipewire-pulse.service

[Service]
ExecStart=$HOME_DIR/.local/bin/omnicaster-vps
Restart=always
RestartSec=3

[Install]
WantedBy=default.target
EOF

say "Acceso remoto por el navegador (noVNC)"
if [ -z "${VNC_PASSWORD:-}" ]; then
  VNC_PASSWORD="$(openssl rand -base64 12 | tr -dc 'A-Za-z0-9' | cut -c1-8)"
fi
x11vnc -storepasswd "$VNC_PASSWORD" "$HOME_DIR/.vnc/passwd" >/dev/null
chmod 600 "$HOME_DIR/.vnc/passwd"

cat > "$UNIT_DIR/omnicaster-vnc.service" <<EOF
[Unit]
Description=VNC de la pantalla de OmniCaster
After=omnicaster-pantalla.service
Requires=omnicaster-pantalla.service

[Service]
ExecStart=/usr/bin/x11vnc -display $DISPLAY_NUM -rfbauth $HOME_DIR/.vnc/passwd -forever -shared -localhost -rfbport 5901 -noxdamage -quiet
Restart=always
RestartSec=2

[Install]
WantedBy=default.target
EOF

LISTEN="6080"
[ "${NOVNC_LOCAL:-0}" = "1" ] && LISTEN="127.0.0.1:6080"
cat > "$UNIT_DIR/omnicaster-novnc.service" <<EOF
[Unit]
Description=noVNC (OmniCaster en el navegador)
After=omnicaster-vnc.service
Requires=omnicaster-vnc.service

[Service]
ExecStart=/usr/bin/websockify --web /usr/share/novnc $LISTEN localhost:5901
Restart=always
RestartSec=2

[Install]
WantedBy=default.target
EOF

chown -R "$VPS_USER:$VPS_USER" "$HOME_DIR/.config" "$HOME_DIR/.local" "$HOME_DIR/.vnc" "$HOME_DIR/Descargas" "$HOME_DIR/Personal"

# Activar los servicios del usuario (con su propio systemd).
RUNTIME="/run/user/$UID_NUM"
for i in $(seq 1 30); do [ -d "$RUNTIME" ] && break; sleep 0.5; done
[ -d "$RUNTIME" ] || die "No arrancó la sesión del usuario $VPS_USER (systemd --user)"
as_user() { sudo -u "$VPS_USER" XDG_RUNTIME_DIR="$RUNTIME" DBUS_SESSION_BUS_ADDRESS="unix:path=$RUNTIME/bus" "$@"; }
as_user systemctl --user daemon-reload
as_user systemctl --user enable pipewire.socket pipewire-pulse.socket wireplumber.service 2>/dev/null || true
as_user systemctl --user restart pipewire.service wireplumber.service 2>/dev/null || true
as_user systemctl --user enable --now omnicaster-pantalla.service omnicaster.service omnicaster-vnc.service omnicaster-novnc.service

# Cortafuegos: solo si ya se usa ufw (no se activa aquí para no cortar el SSH).
if command -v ufw >/dev/null 2>&1 && ufw status 2>/dev/null | grep -q "Status: active"; then
  say "Cortafuegos (ufw)"
  ufw allow "$SRT_PORT/udp" >/dev/null
  [ "${NOVNC_LOCAL:-0}" = "1" ] || ufw allow 6080/tcp >/dev/null
fi

IP="$(curl -fsS4 --max-time 5 https://api.ipify.org 2>/dev/null || hostname -I | awk '{print $1}')"
# Unir el equipo a la nube con un código (si el instalador se bajó de una nube, o con NUBE=...; NUBE=no para saltarlo)
NUBE="${NUBE:-${OC_NUBE_DEFECTO:-}}"
if [ -n "$NUBE" ] && [ "$NUBE" != "no" ]; then
  r=""
  if [ -r /dev/tty ] && { true </dev/tty; } 2>/dev/null; then
    printf '\n¿Unir este equipo a %s con un código ahora? [S/n] ' "$NUBE" >/dev/tty
    IFS= read -r r </dev/tty || true
  else
    r="n"
  fi
  case "$r" in n|N|no|No|NO)
    echo "Para unirlo más tarde: wget -qO- ${NUBE#https://}/join | sudo bash" ;;
  *)
    if curl -fsSL "${NUBE%/}/join" -o /tmp/unir-nube.sh 2>/dev/null || curl -fsSL "https://raw.githubusercontent.com/$REPO/main/scripts/linux/unir-nube.sh" -o /tmp/unir-nube.sh; then
      NUBE="$NUBE" OC_USER="$VPS_USER" TIPO="vps" bash /tmp/unir-nube.sh || echo "No se ha unido. Para probar de nuevo: wget -qO- ${NUBE#https://}/join | sudo bash"
    fi ;;
  esac
fi

say "Listo"
cat <<EOF
OmniCaster ya está en marcha en el VPS y arrancará solo al encenderlo.

  Entrar:      http://$IP:6080/vnc.html   (contraseña: $VNC_PASSWORD)
  Registro:    $HOME_DIR/miradio.log
  Reiniciar:   sudo -u $VPS_USER XDG_RUNTIME_DIR=$RUNTIME systemctl --user restart omnicaster

Dentro de OmniCaster:
  1. Ajustes › Sonido › Motor: «Nativo».
  2. Ajustes › Nube: si no lo has unido con el código, únelo al maestro como «Relevo»
     (o luego: wget -qO- cloud.ngradio.es/join | sudo bash).
  3. Ajustes › Emisión › «Relevo: señal del estudio»: actívalo (puerto $SRT_PORT).
     En el proveedor del VPS, abre el puerto $SRT_PORT en UDP si tiene cortafuegos.
  4. Ajustes › Emisión: la salida Icecast (FLAC) hacia tu servidor HLS.
  En el estudio no hay que tocar nada: el maestro le dice adónde mandar la señal.

El acceso por noVNC no va cifrado: cambia la contraseña cuando quieras
(VNC_PASSWORD=... sudo -E bash instalar-vps.sh) o usa NOVNC_LOCAL=1 y entra
por un túnel SSH:  ssh -L 6080:localhost:6080 usuario@$IP
EOF
}

principal "$@"
