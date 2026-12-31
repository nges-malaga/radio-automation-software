import type { Track } from "./types";

/**
 * Fila que se ve → posición en la lista guardada. Las pistas desactivadas o
 * que ya no están en la biblioteca siguen en la lista pero no tienen fila, así
 * que el número de fila y la posición no coinciden siempre. `row` igual al
 * número de filas = al final.
 */
export function rowToPos(ids: string[], tracks: Track[] | Map<string, Track>, row: number): number {
  const byId = tracks instanceof Map ? tracks : new Map(tracks.map((t) => [t.id, t]));
  let seen = -1;
  for (let k = 0; k < ids.length; k += 1) {
    const t = byId.get(ids[k]);
    if (!t || t.disabled) continue;
    seen += 1;
    if (seen === row) return k;
  }
  // Más allá de la última fila: justo después de la última visible.
  if (row > seen) {
    for (let k = ids.length - 1; k >= 0; k -= 1) {
      const t = byId.get(ids[k]);
      if (t && !t.disabled) return k + 1;
    }
    return ids.length;
  }
  return ids.length;
}

/** Posición en la lista guardada → fila que se ve (-1 si esa pista no se ve). */
export function posToRow(ids: string[], tracks: Track[] | Map<string, Track>, pos: number): number {
  const byId = tracks instanceof Map ? tracks : new Map(tracks.map((t) => [t.id, t]));
  let row = -1;
  for (let k = 0; k <= pos && k < ids.length; k += 1) {
    const t = byId.get(ids[k]);
    if (t && !t.disabled) row += 1;
    if (k === pos) return t && !t.disabled ? row : -1;
  }
  return -1;
}

/**
 * Mueve la fila `from` para que quede en la fila `to` (contada después de
 * quitarla, como la manda la lista), moviendo la pista de verdad y dejando en
 * su sitio las que no se ven.
 */
export function moveRow(ids: string[], tracks: Track[] | Map<string, Track>, from: number, to: number): string[] {
  const byId = tracks instanceof Map ? tracks : new Map(tracks.map((t) => [t.id, t]));
  const f = rowToPos(ids, byId, from);
  if (f >= ids.length || from === to) return ids;
  // Fila delante de la cual queda, contada antes de quitar la movida.
  const before = to > from ? to + 1 : to;
  let t = rowToPos(ids, byId, before);
  const copy = [...ids];
  const [moved] = copy.splice(f, 1);
  if (f < t) t -= 1;
  copy.splice(Math.max(0, Math.min(copy.length, t)), 0, moved);
  return copy;
}

/** Posición de `id` más cercana a `near` (una pista puede repetirse en la lista). */
export function nearestIndex(ids: string[], id: string, near: number): number {
  let best = -1;
  for (let i = 0; i < ids.length; i++) {
    if (ids[i] !== id) continue;
    if (best < 0 || Math.abs(i - near) < Math.abs(best - near) || (Math.abs(i - near) === Math.abs(best - near) && i > best)) best = i;
  }
  return best;
}
