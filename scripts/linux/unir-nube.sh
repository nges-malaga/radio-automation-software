#!/usr/bin/env bash
# Une este equipo (quiosco o VPS con OmniCaster) a OmniCaster Cloud con un código:
# el equipo enseña un código de 6 letras y se acepta en el panel de la nube
# (Nodos › Conectar con código). Sin pasar archivos.
#
# Uso (como root):
#   wget -qO- cloud.ngradio.es/join | sudo bash
#
# Opciones (variables de entorno):
#   NUBE=https://cloud.ngradio.es   dirección de la nube (si no, la de donde se descargó, o la pregunta)
#   OC_USER=radio                   usuario que ejecuta OmniCaster (si no, KIOSK_USER, VPS_USER o radio)
#   TIPO=quiosco|vps                qué equipo es (para el panel)
#   NOMBRE=estudio-2                nombre que verá el panel (si no, el del equipo)

set -euo pipefail

# Todo dentro de principal(): bash lee el script entero antes de empezar (se puede ejecutar desde la red).
principal() {

say() { printf '\n\033[1;34m==> %s\033[0m\n' "$*"; }
die() { printf '\n\033[1;31mERROR: %s\033[0m\n' "$*" >&2; exit 1; }
# Preguntas al teclado aunque el script llegue por la tubería
tty_ok() { [ -r /dev/tty ] && [ -w /dev/tty ] && { true </dev/tty; } 2>/dev/null; }
pregunta() { local r=""; tty_ok && { printf '%s' "$1" >/dev/tty; IFS= read -r r </dev/tty || true; }; printf '%s' "$r"; }

[ "$(id -u)" -eq 0 ] || die "Ejecútalo como administrador (con sudo delante)"

OC_USER="${OC_USER:-${KIOSK_USER:-${VPS_USER:-radio}}}"
TIPO="${TIPO:-quiosco}"
NUBE="${NUBE:-${OC_NUBE_DEFECTO:-}}"
if [ -z "$NUBE" ]; then
  NUBE="$(pregunta "Dirección de la nube (p. ej. cloud.ngradio.es): ")"
  [ -n "$NUBE" ] || die "Falta la dirección de la nube (NUBE=...)"
fi
case "$NUBE" in http://localhost*|http://127.*|https://*) ;; http://*) NUBE="https://${NUBE#http://}" ;; *) NUBE="https://$NUBE" ;; esac
NUBE="${NUBE%/}"

HOME_DIR="$(getent passwd "$OC_USER" | cut -d: -f6)"
[ -n "$HOME_DIR" ] || die "No existe el usuario $OC_USER (OC_USER=...)"
DATA_DIR="$HOME_DIR/.local/share/com.miradio.app"

if ! command -v curl >/dev/null 2>&1 || ! command -v jq >/dev/null 2>&1; then
  say "Instalando curl y jq"
  DEBIAN_FRONTEND=noninteractive apt-get install -y -q curl jq >/dev/null </dev/null || die "No pude instalar curl y jq"
fi

if [ -s "$DATA_DIR/maestro.json" ]; then
  ya="$(jq -r '"\(.station.name) (\(.api)) como «\(.node.name)»"' "$DATA_DIR/maestro.json" 2>/dev/null || echo "una nube")"
  r="$(pregunta "Este equipo ya está unido a $ya. ¿Unirlo de nuevo? [s/N] ")"
  case "$r" in s|S|si|sí|SI|Sí) ;; *) echo "No se cambia nada."; exit 0 ;; esac
fi

NOMBRE="${NOMBRE:-$(hostname)}"
say "Pidiendo un código a $NUBE"
resp="$(curl -fsS --max-time 20 -X POST "$NUBE/v1/pair/start" -H 'content-type: application/json' \
  -d "$(jq -nc --arg n "$NOMBRE" --arg k "$TIPO" '{name:$n,kind:$k}')" 2>&1)" || die "La nube no responde ($NUBE): $resp"
CODE="$(jq -r .code <<<"$resp")"; SECRET="$(jq -r .secret <<<"$resp")"; DURA="$(jq -r .expiresIn <<<"$resp")"
[ -n "$CODE" ] && [ "$CODE" != null ] || die "Respuesta rara de la nube: $resp"

cat <<MSG

   ════════════════════════════════════════

        Código para la nube:   $(printf '\033[1;37m%s\033[0m' "$CODE")

   ════════════════════════════════════════

   En el panel ($NUBE) › Nodos › «Conectar con código»,
   escribe el código, comprueba que es «$NOMBRE» y acéptalo.
   Caduca en $((DURA / 60)) minutos. (Ctrl+C para cancelar)

MSG
fin=$(( $(date +%s) + DURA ))
while [ "$(date +%s)" -lt "$fin" ]; do
  sleep 3
  r="$(curl -fsS --max-time 15 -X POST "$NUBE/v1/pair/poll" -H 'content-type: application/json' \
    -d "$(jq -nc --arg c "$CODE" --arg s "$SECRET" '{code:$c,secret:$s}')" 2>/dev/null)" || continue
  case "$(jq -r .state <<<"$r")" in
    approved)
      install -d -o "$OC_USER" -g "$OC_USER" "$(dirname "$DATA_DIR")" "$DATA_DIR"
      jq '.join' <<<"$r" > "$DATA_DIR/maestro.json"
      chown "$OC_USER:$OC_USER" "$DATA_DIR/maestro.json"; chmod 600 "$DATA_DIR/maestro.json"
      say "Unido: $(jq -r '"\(.join.station.name) como «\(.join.node.name)»"' <<<"$r")"
      # Si OmniCaster ya está abierto, se cierra y se vuelve a abrir solo con la nube
      if pkill -f OmniCaster.AppImage 2>/dev/null; then echo "OmniCaster se reinicia para conectarse."; fi
      exit 0 ;;
    rejected) die "Rechazado en el panel: este equipo no se une." ;;
    expired) break ;;
  esac
done
die "El código ha caducado. Vuelve a probar: wget -qO- ${NUBE#https://}/join | sudo bash"
}

principal "$@"
