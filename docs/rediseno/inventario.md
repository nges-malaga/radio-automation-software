# Rediseño de OmniCaster Studio: inventario de funciones

Dónde está hoy cada función y dónde quedaría. Ninguna se retira sin aprobación.
Prototipo: [`prototipo-directo.html`](prototipo-directo.html) (se abre en el navegador; datos inventados, sin sonido ni IA).

## Dos pantallas, dos personas

- **Técnico**, monitor grande: lista, elección de canciones, consola, vídeo, acciones y avisos al locutor a la vez.
- **Locutor sin técnico**, panel táctil: qué suena, programas, acciones, canciones con IA y HABLAR en una sola pantalla.

## Directo

| Función | Hoy | Técnico | Táctil |
|---|---|---|---|
| Qué suena, tiempo restante y siguiente | Deck | Barra inferior fija y lista | Arriba, tiempo grande |
| Pausar y pasar a la siguiente | Barra inferior | Barra inferior | Barra inferior |
| Pista anterior y saltar dentro de la canción | Barra y deck | Detalle de la canción que suena | Ventana Lista |
| HABLAR | Barra inferior | Barra inferior | Barra inferior, siempre accesible |
| Habilitado o manual de HABLAR | Junto a HABLAR | Consola | Ventana Consola |
| AutoDJ | Barra inferior | Barra inferior | Barra inferior |
| Rotación y crossfade | Barra inferior | Panel que abre AutoDJ | Panel que abre AutoDJ |
| Programa y LIVE | Barra del programa | Cabecera | Arriba a la derecha |
| Confirmación de presencia en directo | Ventana | Aviso en la cabecera | Aviso a pantalla |
| Grabación del directo | Barra del programa | Cabecera | Cabecera |
| Audiencia | Barra del programa | Cabecera, abre detalle | Cabecera |
| Emitir audio y vídeo | Cabecera | Cabecera, por separado | Solo estado |
| Acciones | Panel lateral / pestaña | Bajo Elegir canción | Siempre visibles |
| Lista: ordenar y quitar | Iconos en cada fila | Detalle de la fila elegida y arrastrar | Ventana Lista |
| Lista: varias listas, bucle, vaciar y generar | Cabecera de la lista | Menú de la lista | Ventana Lista |
| Acciones dentro de la lista | Botón + Acción | Arrastrar a la lista | Ventana Lista |
| Cue | Icono en cada fila | «Oír antes» | «Oír antes» |
| Sugerencias según lo hablado | Botón Sugerir | Elegir canción | Primera pestaña de canciones |
| Pedir canciones a la IA | Ventana del asistente | Elegir canción | Pestaña «Pedir a la IA» |
| Descartar una sugerencia | Panel de sugerencias | Menú de la sugerencia | Menú de la sugerencia |
| Buscar en la biblioteca | Biblioteca | Elegir canción | Pestaña Buscar |
| Fuentes de vídeo al aire | Conmutador | Vídeo al aire | Menú Más |
| Prompter | Panel lateral / pestaña | Aviso al locutor; completo en Consola | Menú Más |
| Chat de oyentes y llamadas | Bajo la lista | Aparecen al haber actividad | Aviso con respuesta |
| Uso del equipo (CPU, red) | Cabecera | Solo si hay un problema; detalle en Ajustes | No |

## Preparar

Biblioteca y sus filtros, listas, grupos y separadores, historial, marcadores, metadatos manuales y con IA,
portadas, intros habladas y pisadores, normalizador, repetidas, calidad, importación de archivos, carpetas, CD, M3U y enlaces.

## Programación

Calendario único con eventos, campañas, franjas del AutoDJ, curva de energía, tipos de medio, programas y edición de acciones.

## Consola

Canales, buses, salidas, envíos, procesadores, plugins, PFL, escenas de HABLAR, fuentes de vídeo, cartelas y prompter completo.

## Ajustes

Hoy tiene 389 entradas en el buscador. Se queda lo que se configura una vez:

| Página actual | Destino |
|---|---|
| General, Tarjetas de sonido, Mantenimiento, Acceso remoto, Red | Ajustes |
| Nube, Control remoto, IA, API, Notificaciones, Llamadas | Ajustes |
| Streaming (destinos y claves), motor de vídeo | Ajustes |
| Programas, Eventos, Campañas, AutoDJ, Tipos de medio, Acciones | Programación |
| Plugins, HABLAR, fuentes de vídeo | Consola |

Las entradas del buscador se conservan y llevan al sitio nuevo.

## Nuevo

- Avisos entre técnico y locutor, en los dos sentidos. Hoy solo existe el prompter hacia el locutor.
- Peticiones rápidas a la IA: más tranquila, subir el ritmo, mismo ambiente, no ha sonado hoy.
- Motivo de cada sugerencia siempre a la vista, y deshacer al cambiar la lista.

## Pendiente de dibujar

Menú Más del táctil, grabación, audiencia, chat, llamadas, menú de la lista, y las vistas Preparar, Programación, Consola y Ajustes.
