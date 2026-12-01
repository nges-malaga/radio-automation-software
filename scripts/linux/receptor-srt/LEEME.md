# OmniCaster Receptor SRT

Un pequeño servicio para el equipo del centro emisor FM. Recibe por SRT el
programa que emite OmniCaster (Ajustes › Streaming › Añadir SRT) y:

- lo saca por la **tarjeta de sonido**, hacia la entrada de audio del emisor, o
- lo vuelve a servir por **HTTP** en MP3 (`http://EQUIPO:8000/directo`), para un
  equipo que solo sabe pedir un stream.

Si se pierde la señal, reintenta enseguida. Si sigue sin señal, suena el
**audio de respaldo** (un archivo, una carpeta o la URL de un stream Icecast) y vuelve a probar cada minuto.
Arranca solo al encender el equipo y se reinicia si falla.

## Instalación (Ubuntu 22.04/24.04 o Debian 12)

```bash
curl -fsSL https://raw.githubusercontent.com/nges-malaga/radio-automation-software/main/scripts/linux/receptor-srt/instalar-receptor-srt.sh -o instalar-receptor-srt.sh
sudo SERVIDOR=vps.midominio.com CLAVE='la clave de OmniCaster' bash instalar-receptor-srt.sh
```

Después, los ajustes se cambian en `/etc/omnicaster-receptor.conf`, y luego
se ejecuta `sudo systemctl restart omnicaster-receptor`.

## Cómo emparejarlo con OmniCaster

Lo normal: el VPS tiene IP pública y el centro emisor está detrás de un router.

| | OmniCaster (VPS) | Receptor (centro emisor) |
|---|---|---|
| Modo | **Listener**, puerto UDP 9710 (abre ese puerto en el VPS) | **caller**, `SERVIDOR=` la dirección del VPS |
| Latencia | 500 ms (o más en enlaces malos) | la misma: `LATENCIA_MS=500` |
| Clave | la que pongas (10 a 64 caracteres) | la misma: `CLAVE=` |
| Stream ID | vacío | vacío |

Al revés también funciona: el receptor en `MODO=listener`, con su puerto UDP
abierto en el router, y OmniCaster en caller apuntando a él.

## Órdenes

| Orden | Qué hace |
|---|---|
| `omnicaster-receptor estado` | En antena / respaldo / conectando, y desde cuándo |
| `omnicaster-receptor tarjetas` | Nombres de las tarjetas para `TARJETA=` |
| `journalctl -u omnicaster-receptor -f` | Registro en directo |
| `sudo systemctl restart omnicaster-receptor` | Aplicar cambios |

## Límites

- En modo HTTP solo atiende a un oyente a la vez (pensado para el equipo del
  emisor, no para el público).
- Al pasar de respaldo a señal hay unos segundos de silencio mientras conecta.
- No detecta si la señal llega pero en silencio: solo si se corta.
- No hay versión para Windows (de momento).
