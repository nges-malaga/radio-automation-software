/**
 * Por qué fila empieza la lista cuando hay que arrancarla sola (al abrir, o
 * tras un silencio). Con el AutoDJ nunca desde arriba: ahí están las ya
 * emitidas y volverían a sonar todas antes que las pendientes.
 */
export function filaDeArranque(ids: string[], sesion: string, historial: { trackId: string }[], autodj: boolean): number {
  const enSesion = sesion ? ids.indexOf(sesion) : -1;
  if (enSesion >= 0) return enSesion;
  if (!autodj || ids.length === 0) return 0;
  // La siguiente a la última emitida que siga en la lista (la más reciente primero).
  for (const h of historial.slice(0, 5)) {
    const i = ids.lastIndexOf(h.trackId);
    if (i >= 0) return Math.min(i + 1, ids.length - 1);
  }
  return 0;
}
