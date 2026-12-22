# OmniCaster Receptor (Windows)

App pequeña para el equipo del centro emisor: llama por SRT al estudio, saca
la señal por la tarjeta de sonido hacia el emisor FM y, si se corta, pone el
audio de respaldo (archivo, carpeta o la URL de un stream Icecast) hasta que vuelve (sin huecos: sigue llamando mientras suena).
Vive en la bandeja del sistema y arranca con Windows.

## Cómo se conecta

1. En OmniCaster (estudio): Ajustes › Streaming › **Añadir SRT**, modo
   **Listener**, con su puerto UDP (p. ej. 9710; el 9000 lo usa la API tipo RadioBOSS) y una clave. Ese puerto se
   abre en el router del estudio hacia el PC de OmniCaster. El estudio tiene que
   estar unido al maestro: publica allí la señal (puerto, latencia, clave y su IP
   pública, o la «Dirección pública» si se pone una).
2. En el panel del maestro: alta de un equipo de tipo **Receptor SRT**. Da un
   archivo `.omnicaster`: esa es la credencial.
3. En el receptor: **Cargar archivo…** con esa credencial. Pregunta al maestro
   adónde llamar y se conecta solo; si el estudio cambia de IP, lo sigue.

Sin maestro también funciona: «Conexión a mano» con la dirección, el puerto, la
clave y la latencia.

Cada puerto en listener atiende a un receptor a la vez: para dos emisores, dos
emisiones SRT con puertos distintos (y en cada receptor, «Señal del estudio»).

## Procesado para FM (pestaña FM)

- **Audio tal cual**: para emisores con procesador propio o un procesador externo.
- **Audio L/R procesado**: limitador con preénfasis (50/75 µs), recortador y
  filtro de 15 kHz (más de 55 dB a 19 kHz). El preénfasis lo puede poner el
  emisor (salida plana) o el receptor (salida preenfatizada).
- **Señal MPX**: lo anterior más el codificador estéreo (piloto 19 kHz,
  subportadora 38 kHz enganchada al piloto) y RDS opcional (57 kHz: código PI,
  nombre de 8 letras, tipo de programa, radiotexto con lo que suena, RT+ con
  artista y título por separado y la hora CT cada minuto, con hora NTP). Necesita
  una tarjeta que funcione a 192 kHz; la señal sale igual por los dos canales.

## FFmpeg

Usa el `ffmpeg.exe` que haya junto al programa o, si no, lo descarga la primera
vez (BtbN, LGPL, comprobando su firma) en su carpeta de datos.

## Compilar

Actions › «Compilar Receptor SRT (Windows)» › Run workflow (con «publicar»
crea la Release `receptor-vX.Y.Z`). En local: `cd receptor && npm ci && npm run tauri build`.
