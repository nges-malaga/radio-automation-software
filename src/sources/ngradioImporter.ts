import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { fold } from "../fold";
import type { Track } from "../types";
import { base, getRows } from "./ngradioCatalog";
import { ngradioClips } from "./ngradioClips";
import type { Source, SourceItem } from "./types";

/**
 * Catálogo propio de la emisora: Studio lista lo que ya está en el bucket y lo
 * baja. No pide importaciones ni consulta fuentes externas.
 */
export const DEFAULT_BASE = "https://music-bot.ngradio.es";

/** Fila de `GET /library`. */
export interface CatalogTrack {
  id: number | string;
  isrc?: string | null;
  artist: string;
  albumartist?: string | null;
  title: string;
  album?: string | null;
  genre?: string | null;
  label?: string | null;
  date?: string | null;
  track_no?: number | null;
  disc_no?: number | null;
  bpm?: number | null;
  gain?: number | null;
  /** Milisegundos */
  duration: number;
  quality: "flac" | "mp3";
  lufs_i?: number | null;
  lufs_tp?: number | null;
  lra?: number | null;
  size?: number | null;
  sha256: string;
  r2_key?: string | null;
  path?: string | null;
  cover?: string | null;
}

export interface CatalogItem extends SourceItem {
  track: CatalogTrack;
}

const isrcOf = (x?: string | null) => (x ?? "").replace(/[^a-z0-9]/gi, "").toUpperCase();
const nameOf = (artist: string, title: string) => `${fold(artist).trim()}|${fold(title).trim()}`;

/** Busca en la biblioteca de Studio: por ISRC o por artista, título y duración. */
function finder(tracks: Track[]) {
  const isrcs = new Map<string, string>();
  const names = new Map<string, Track[]>();
  for (const t of tracks) {
    // El videoclip de una canción no es la canción
    if (/\.(mp4|m4v|mov|mkv)$/i.test(t.file ?? "")) continue;
    if (isrcOf(t.isrc)) isrcs.set(isrcOf(t.isrc), t.id);
    const k = nameOf(t.artist, t.title);
    names.set(k, [...(names.get(k) ?? []), t]);
  }
  return (t: CatalogTrack): string | undefined =>
    (isrcOf(t.isrc) && isrcs.get(isrcOf(t.isrc))) ||
    (names.get(nameOf(t.artist, t.title)) ?? []).find((x) => Math.abs(x.durationSecs - t.duration / 1000) < 3)?.id;
}

export const ngradioImporter: Source<CatalogItem, CatalogTrack> = {
  id: "ngradio-importer",
  label: "Catálogo → biblioteca",
  videos: ngradioClips as unknown as Source<SourceItem>,
  ready: (c) => /^https?:\/\/[^/]/.test(base(c)),

  async search(q, { config, tracks }, signal) {
    const rows = await getRows<CatalogTrack>(config, `/library?q=${encodeURIComponent(q.trim())}&limit=50&offset=0`, signal);
    const have = finder(tracks);
    return rows.map((t) => {
      const trackId = have(t);
      return {
        id: String(t.id),
        artist: t.artist ?? "",
        title: t.title ?? "",
        album: t.album ?? "",
        duration: Math.round((t.duration || 0) / 1000),
        cover: t.cover ?? "",
        quality: t.quality === "mp3" ? "mp3" : "flac",
        inLibrary: trackId !== undefined,
        trackId,
        track: t,
      };
    });
  },

  async import(item, onProgress, { config, catalogue }) {
    const t = item.track;
    const job = `${item.id}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
    onProgress({ fase: "en cola", progreso: 0 });
    const off = await listen<{ job: string; fraction: number }>("catalog://progress", (e) => {
      if (e.payload.job === job) onProgress({ fase: "trabajando", progreso: e.payload.fraction });
    });
    try {
      // Lo baja el motor: escribe en la carpeta de música, comprueba el
      // sha256 y, si no coincide, borra el archivo y da error.
      const path = await invoke<string>("catalog_download", {
        job,
        url: `${base(config)}/tracks/${encodeURIComponent(item.id)}/file`,
        token: config.token.trim(),
        fallback: `${t.artist} - ${t.title}.${t.quality === "mp3" ? "mp3" : "flac"}`,
        sha256: t.sha256 ?? "",
        size: t.size ?? 0,
      });
      await catalogue(path);
      onProgress({ fase: "listo", progreso: 1 });
      return { ...t, path };
    } catch (e) {
      onProgress({ fase: "error", progreso: 0 });
      throw e instanceof Error ? e : new Error(String(e));
    } finally {
      off();
    }
  },
};
