import type { Track } from "./types";

/** Lo que manda `list_tracks_since`. */
export interface TracksDelta {
  rev: number;
  changed: Track[];
  /** Todas las canciones en su orden, solo si se añadió, quitó o movió alguna */
  order: string[] | null;
}

/** Aplica los cambios conservando los objetos de las canciones que siguen igual. */
export function applyTracksDelta(prev: Track[], d: TracksDelta): Track[] {
  if (!d.order && d.changed.length === 0) return prev;
  const fresh = new Map(d.changed.map((t) => [t.id, t]));
  if (!d.order) return prev.map((t) => fresh.get(t.id) ?? t);
  const old = new Map(prev.map((t) => [t.id, t]));
  return d.order.map((id) => fresh.get(id) ?? old.get(id)).filter((t): t is Track => !!t);
}
