# OmniCaster en Linux

- **Quiosco** (equipo del estudio con pantalla y tarjeta de sonido): abajo.
- **VPS de relevo** (sin pantalla ni tarjeta; emite siempre y el estudio
  toma la antena cuando llama por SRT): `instalar-vps.sh`, al final.

# Modo quiosco

El equipo arranca directamente en OmniCaster: sin escritorio, sin barra de
tareas y sin nada más. Si OmniCaster se cierra o se cuelga, se vuelve a abrir.

## Instalación

1. Instala **Debian 12** o **Ubuntu Server 22.04/24.04** *sin escritorio*
   (solo «servidor SSH» y «utilidades estándar»).
2. Entra como administrador y ejecuta:

   ```bash
   wget -qO- cloud.ngradio.es/install | sudo bash
   ```

   (Instrucciones en https://cloud.ngradio.es/install. Lo mismo a mano:
   `curl -fsSL https://raw.githubusercontent.com/nges-malaga/radio-automation-software/main/scripts/linux/instalar-quiosco.sh -o instalar-quiosco.sh && sudo bash instalar-quiosco.sh`)

3. Al terminar ofrece **unir el equipo a la nube con un código**: sale un código
   de 6 letras; en el panel de la nube › Nodos › «Conectar con código», escríbelo
   y acéptalo. (Más tarde, o en un equipo ya instalado:
   `wget -qO- cloud.ngradio.es/join | sudo bash`.)
4. Reinicia (`sudo reboot`). Arranca solo en OmniCaster con el usuario `radio`.

En el primer arranque OmniCaster instala de serie LSP Plugins, Airwindows y
Dragonfly Reverb (y los mantiene al día; más en Ajustes › Plugins VST).

Opciones: `wget -qO- cloud.ngradio.es/install | sudo KIOSK_USER=estudio CABLES=6 PLUGINS="lsp dragonfly" bash`, o
`MIRADIO_APPIMAGE=/ruta/OmniCaster.AppImage` para instalar un AppImage concreto.

## Carpetas en la red

En OmniCaster › Ajustes › Acceso remoto › «Carpetas en la red»: pon una
contraseña (no es la de Linux del instalador) y pulsa «Compartir carpetas». Se
entra con el usuario `radio`: en Windows, `\\IP` en el Explorador; en un Mac,
Finder › Ir › Conectarse al servidor › `smb://IP`. Carpetas: Musica, Plugins y
Descargas.

## CD de música

Al meter un CD, OmniCaster busca sus datos y ofrece grabarlo en FLAC en la
biblioteca (también con el botón «Grabar CD» de arriba). Necesita `cdparanoia`
y que el usuario esté en el grupo `cdrom`; el instalador pone las dos cosas. En
un quiosco instalado antes:

```bash
sudo apt install cdparanoia && sudo usermod -aG cdrom radio && sudo reboot
```

## Para el técnico

| Atajo | Qué hace |
|---|---|
| Ctrl+Alt+T | Terminal |
| Ctrl+Alt+R | Reiniciar OmniCaster |
| Ctrl+Alt+F2 | Consola de texto (vuelve con Ctrl+Alt+F1) |

Registro de OmniCaster: `~radio/miradio.log`. Quitar el arranque automático:
`sudo rm /etc/systemd/system/getty@tty1.service.d/miradio-autologin.conf`.

## Audio

- **Tarjetas de sonido**: OmniCaster las usa directamente (aparecen como
  `hw:…`), con todos sus canales y la menor latencia.
- **Cables virtuales** (en lugar de VB-Matrix/Voicemeeter): «OmniCaster Cable 1…N»,
  de 8 canales. Lo que una salida de la mesa manda a un cable se recoge como
  entrada eligiendo ese mismo cable.
- Usa el **motor nativo** de audio (Ajustes › Sonido › Motor).

## Diferencias con Windows

- Plugins VST3: solo los que tienen versión para Linux.
- La pantalla de emisión y «Lo que está sonando» se capturan con X11; el
  compositor (picom) que instala el script permite capturarlas aunque estén
  tapadas u ocultas.
- FFmpeg viene del sistema (se actualiza con `apt`).
- NDI: Ajustes › Vídeo › NDI › «Instalar NDI» (baja la librería oficial). El instalador ya deja Avahi, que hace falta para encontrar las fuentes de la red.

## Acceso remoto

El instalador deja preparados (apagados) tres servicios que se manejan desde
OmniCaster › Ajustes › **Acceso remoto**, sin terminal:

- **VNC** (x11vnc): ver y manejar la pantalla del equipo desde otro ordenador.
  Con contraseña; opcionalmente, solo a través de WireGuard.
- **WireGuard**: se importa el `.conf` que da el servidor (sin órdenes
  PostUp/PreUp, por seguridad) y se conecta o desconecta desde ahí.
- **Samba**: comparte la carpeta de música como `\\IP\Musica` (usuario del
  quiosco y la contraseña que se ponga ahí).

Las acciones de sistema las hace `/usr/local/bin/omnicaster-remote`, el único
programa que el usuario del quiosco puede ejecutar como administrador.

## Receptor SRT (centro emisor)

Para recibir en el centro emisor FM la señal SRT de OmniCaster y sacarla por
la tarjeta de sonido (o por HTTP), mira [receptor-srt/LEEME.md](receptor-srt/LEEME.md).


# VPS de relevo

Un VPS con OmniCaster que emite siempre (por ejemplo, a tu servidor HLS por
Icecast FLAC). Cuando el estudio físico le llama por SRT, el estudio sale al
aire por encima de la programación; si se corta, sigue la lista del VPS.

Probado para Ubuntu 24.04. Con 4 núcleos y 8 GB de RAM va sobrado (OmniCaster,
la pantalla virtual y la codificación FLAC usan menos de 1 núcleo y ~1,5 GB).
El disco lo ocupa la música que se baje del maestro: en Ajustes › Nube elige
«Bajar solo la de las listas y los eventos».

```bash
wget -qO- cloud.ngradio.es/install/vps | sudo bash
```

(Instrucciones en https://cloud.ngradio.es/install/vps.)

Al terminar muestra la dirección (`http://IP:6080/vnc.html`) y la contraseña
para manejar OmniCaster desde el navegador. Opciones: `VNC_PASSWORD=...`,
`NOVNC_LOCAL=1` (solo por túnel SSH), `SCREEN=1920x1080`, `VPS_USER=radio`.

Después, dentro de OmniCaster: motor «Nativo», unir al maestro como «Relevo»,
activar Ajustes › Emisión › «Relevo: señal del estudio» (abre ese puerto UDP
en el cortafuegos del proveedor) y crear la salida Icecast. En el estudio no
hay que configurar nada: el maestro le pasa la dirección, el puerto y la clave
del relevo, y el estudio le manda la señal solo (Ajustes › Nube › Relevo).
