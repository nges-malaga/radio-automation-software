import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { fold } from "../fold";
import type { Track } from "../types";
import type { Source, SourceConfig, SourceItem } from "./types";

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

const base = (c: SourceConfig) => c.url.trim().replace(/\/+$/, "");
const isrcOf = (x?: string | null) => (x ?? "").replace(/[^a-z0-9]/gi, "").toUpperCase();
const nameOf = (artist: string, title: string) => `${fold(artist).trim()}|${fold(title).trim()}`;

/** Busca en la biblioteca de Studio: por ISRC o por artista, título y duración. */
function finder(tracks: Track[]) {
  const isrcs = new Set<string>();
  const names = new Map<string, number[]>();
  for (const t of tracks) {
    if (isrcOf(t.isrc)) isrcs.add(isrcOf(t.isrc));
    const k = nameOf(t.artist, t.title);
    names.set(k, [...(names.get(k) ?? []), t.durationSecs]);
  }
  return (t: CatalogTrack) =>
    (!!isrcOf(t.isrc) && isrcs.has(isrcOf(t.isrc))) ||
    (names.get(nameOf(t.artist, t.title)) ?? []).some((d) => Math.abs(d - t.duration / 1000) < 3);
}

function reason(status: number): string {
  if (status === 401 || status === 403) return "El catálogo no acepta el token: revísalo en Ajustes › Nube";
  if (status === 404 || status === 410) return "Ese archivo ya no está en el catálogo";
  return `El catálogo ha respondido con un error (${status})`;
}

export const ngradioImporter: Source<CatalogItem, CatalogTrack> = {
  id: "ngradio-importer",
  label: "Catálogo → biblioteca",
  ready: (c) => /^https?:\/\/[^/]/.test(base(c)),

  async search(q, { config, tracks }, signal) {
    const url = `${base(config)}/library?q=${encodeURIComponent(q.trim())}&limit=50&offset=0`;
    const token = config.token.trim();
    let res: Response;
    try {
      res = await fetch(url, { headers: token ? { Authorization: `Bearer ${token}` } : {}, signal });
    } catch (e) {
      if (signal?.aborted) throw e;
      throw new Error("No se puede conectar con el catálogo");
    }
    if (!res.ok) throw new Error(reason(res.status));
    const rows = (await res.json()) as CatalogTrack[];
    if (!Array.isArray(rows)) throw new Error("El catálogo ha respondido algo que no es una lista");
    const have = finder(tracks);
    return rows.map((t) => ({
      id: String(t.id),
      artist: t.artist ?? "",
      title: t.title ?? "",
      album: t.album ?? "",
      duration: Math.round((t.duration || 0) / 1000),
      cover: t.cover ?? "",
      quality: t.quality === "mp3" ? "mp3" : "flac",
      inLibrary: have(t),
      track: t,
    }));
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
