import type { Program, SongCorner } from "./types";
import type { VideoState } from "./videoSurface";

/**
 * Programa en LIVE: lo que sale en vídeo es suyo, no de la canción. Primero su
 * cartela; si no tiene o no se puede abrir, su portada con su nombre. Un
 * videoclip sigue siendo de la canción (con la cartela detrás, por si falla). La canción que suena va en un rincón.
 */
export function withProgram(st: VideoState, p: Program | undefined, corner: SongCorner = "br"): VideoState {
  if (!p) return st;
  const slate = { programImage: p.image ?? "" };
  if (st.isVideo) return { ...st, ...slate };
  const song = st.music && st.playing && st.title && corner !== "off" ? { title: st.title, artist: st.artist, cover: st.cover, corner } : undefined;
  return { ...st, ...slate, song, programCard: true, audioMode: "cover", title: p.name, artist: p.subtitle, cover: p.cover || st.logo || "" };
}
