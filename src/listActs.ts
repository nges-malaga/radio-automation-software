import type { ListAct, StudioAction, Track } from "./types";
import { nearestIndex } from "./rowpos";

/**
 * Acciones puestas en una lista de emisión, entre canción y canción. Van
 * aparte de `trackIds` (así la nube, el core y las versiones anteriores siguen
 * viendo solo canciones) y cada una recuerda detrás de qué pista está.
 */

/** Sitio en `ids`: la acción va delante de esa posición (ids.length = al final). */
export function actPos(ids: string[], a: ListAct): number {
  if (a.after ? ids[a.pos - 1] === a.after : a.pos === 0) return a.pos;
  const at = a.after ? nearestIndex(ids, a.after, a.pos - 1) : -1;
  return at >= 0 ? at + 1 : Math.max(0, Math.min(a.pos, ids.length));
}
const place = (ids: string[], a: ListAct, pos: number): ListAct => ({ ...a, pos, after: pos > 0 ? ids[pos - 1] : "" });

/** Pistas que siguen en el mismo orden relativo (las demás se han movido, quitado o añadido): posición vieja → nueva. */
function kept(a: string[], b: string[]): Map<number, number> {
  const out = new Map<number, number>();
  let s = 0;
  while (s < a.length && s < b.length && a[s] === b[s]) out.set(s, s++);
  let ea = a.length;
  let eb = b.length;
  while (ea > s && eb > s && a[ea - 1] === b[eb - 1]) out.set(--ea, --eb);
  const n = ea - s;
  const m = eb - s;
  if (!n || !m) return out;
  if (n * m > 1_000_000) {
    // Demasiado revuelto: cada pista por su nombre.
    for (let i = s; i < ea; i++) {
      const j = b.indexOf(a[i], s);
      if (j >= 0) out.set(i, j);
    }
    return out;
  }
  const w = m + 1;
  const t = new Uint32Array((n + 1) * w);
  for (let i = n - 1; i >= 0; i--)
    for (let j = m - 1; j >= 0; j--) t[i * w + j] = a[s + i] === b[s + j] ? t[(i + 1) * w + j + 1] + 1 : Math.max(t[(i + 1) * w + j], t[i * w + j + 1]);
  for (let i = 0, j = 0; i < n && j < m; ) {
    if (a[s + i] === b[s + j]) out.set(s + i++, s + j++);
    else if (t[(i + 1) * w + j] >= t[i * w + j + 1]) i++;
    else j++;
  }
  return out;
}

/**
 * La lista cambia de `old` a `ids`: cada acción se queda entre las mismas
 * canciones (lo que se meta en ese hueco, una cuña o un evento, suena antes). `playing`: posición (en `old`) de la que suena; las acciones ya
 * pasadas se van con la canción emitida que tenían delante.
 */
export function alignActs(old: string[], acts: ListAct[] | undefined, ids: string[], playing = -1): ListAct[] | undefined {
  if (!acts?.length) return acts;
  const map = kept(old, ids);
  const has = new Set(ids);
  return acts.flatMap((a) => {
    const pos = actPos(old, a);
    if (playing >= 0 && pos <= playing && !has.has(old[pos > 0 ? pos - 1 : 0])) return [];
    for (let k = pos; k < old.length; k++) if (map.has(k)) return [place(ids, a, map.get(k)!)];
    for (let k = pos - 1; k >= 0; k--) if (map.has(k)) return [place(ids, a, map.get(k)! + 1)];
    return [place(ids, a, Math.min(pos, ids.length))];
  });
}

/** Pone o mueve una acción delante de la posición `pos` (detrás de las que ya haya ahí). */
export function putAct(ids: string[], acts: ListAct[] | undefined, a: Pick<ListAct, "uid" | "actionId">, pos: number): ListAct[] {
  const at = Math.max(0, Math.min(ids.length, pos));
  return [...(acts ?? []).filter((x) => x.uid !== a.uid), place(ids, { uid: a.uid, actionId: a.actionId, pos: at, after: "" }, at)];
}
export const newActUid = () => `la${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;

/** Por fila: las acciones que van delante de ella (clave = nº de filas → al final de la lista). */
export function actsByRow(ids: string[], acts: ListAct[] | undefined, tracks: Track[] | Map<string, Track>): Map<number, ListAct[]> {
  const out = new Map<number, ListAct[]>();
  if (!acts?.length) return out;
  const byId = tracks instanceof Map ? tracks : new Map(tracks.map((t) => [t.id, t]));
  const rowAt: number[] = [];
  let row = 0;
  for (const id of ids) {
    rowAt.push(row);
    const t = byId.get(id);
    if (t && !t.disabled) row += 1;
  }
  rowAt.push(row);
  for (const a of acts) {
    const r = rowAt[actPos(ids, a)];
    out.set(r, [...(out.get(r) ?? []), a]);
  }
  return out;
}

/** Con audio propio o que para la música: la lista la espera. Las demás se lanzan al entrar la siguiente canción. */
export const holdsList = (a: StudioAction | undefined): boolean => !!a?.steps.some((s) => s.kind === "stop" || s.kind === "cart" || s.kind === "play");
